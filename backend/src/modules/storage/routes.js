/**
 * /v1/storage
 *   PUT    /object/:bucket/<path>   raw body, Content-Type, `x-upsert: true`   (Bearer)
 *   DELETE /object/:bucket/<path>                                             (Bearer)
 *   GET    /public/:bucket/<path>   public read (or 302 to STORAGE_PUBLIC_URL)
 *   POST   /object/sign/:bucket/<path>  { expiresIn }  → { signedUrl }       (Bearer)
 *          a short-lived link to a PRIVATE file the caller may read (storage.objects
 *          SELECT policy), e.g. a partner's proof document for its owner or an admin
 *   GET    /sign/:bucket/<path>?token=…  serves that file until the token expires
 *
 * Who may write where is decided by the RLS policies on storage.objects (the
 * same policies Supabase Storage enforces, e.g. "avatars/<your uid>/..."):
 * the metadata row is written as the caller FIRST, inside a transaction, and
 * the bytes are stored only if Postgres accepted it.
 */
import express from 'express';
import { wrap, requireUser } from '../../middleware/index.js';
import { badRequest, forbidden, notFound, ApiError } from '../../lib/errors.js';

// Never accept types a browser would execute when served from the API origin
const SAFE_TYPES = /^(image\/(jpeg|png|webp|gif|avif)|application\/pdf)$/;

function objectPath(req) {
  const bucket = req.params.bucket;
  const name = req.params[0];
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(bucket)) throw badRequest('Invalid bucket', 'INVALID_BUCKET');
  if (!name || name.length > 512 || !/^[\w\-./]+$/.test(name) || name.split('/').some((s) => !s || s === '.' || s === '..')) {
    throw badRequest('Invalid object path', 'INVALID_PATH');
  }
  return { bucket, name, key: `${bucket}/${name}` };
}

/**
 * Supabase blocks DELETE on storage.objects unless storage.allow_delete_query is 'true'
 * (so clients can't orphan files). This API is the storage service: it removes the bytes
 * itself, in the same transaction. Set only for the current transaction; the storage.objects
 * row rules still decide which rows the caller may delete.
 */
export const allowStorageDelete = (client) => client.query("SELECT set_config('storage.allow_delete_query', 'true', true)");

export function storageRoutes({ db, storage, config, tokens }) {
  const r = express.Router();
  // Bucket settings (public flag, size limit, allowed types) are configuration, not user data, so
  // they are read with server privileges. On Supabase, storage.buckets has row security with no
  // rule for players, so reading it as the caller saw no buckets at all ("Bucket not found").
  // Who may write or read a FILE is still decided by the storage.objects rules, as the caller.
  const getBucket = async (bucket) =>
    (await db.query('SELECT public, file_size_limit, allowed_mime_types FROM storage.buckets WHERE id = $1', [bucket])).rows[0] || null;
  const publicUrl = (bucket, name) => `${config.publicApiUrl}/v1/storage/public/${bucket}/${name.split('/').map(encodeURIComponent).join('/')}`;

  r.put(
    '/object/:bucket/*',
    requireUser,
    express.raw({ type: () => true, limit: config.storage.maxUploadBytes }),
    wrap(async (req, res) => {
      const { bucket, name, key } = objectPath(req);
      const contentType = (req.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const body = req.body;
      if (!Buffer.isBuffer(body) || !body.length) throw badRequest('Empty upload', 'EMPTY_BODY');
      if (!SAFE_TYPES.test(contentType)) throw new ApiError(415, `Unsupported file type "${contentType}"`, 'UNSUPPORTED_TYPE');
      const upsert = /^true$/i.test(req.get('x-upsert') || '');

      const b = await getBucket(bucket);
      if (!b) throw notFound('Bucket not found', 'BUCKET_NOT_FOUND');
      if (b.file_size_limit && body.length > Number(b.file_size_limit)) throw new ApiError(413, 'File too large', 'PAYLOAD_TOO_LARGE');
      if (b.allowed_mime_types?.length && !b.allowed_mime_types.includes(contentType)) throw new ApiError(415, 'File type not allowed in this bucket', 'UNSUPPORTED_TYPE');

      await db.asUser(req.claims, async (client) => {

        const metadata = JSON.stringify({ mimetype: contentType, size: body.length });
        const sql = upsert
          ? `INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ($1, $2, $3, $4)
             ON CONFLICT (bucket_id, name) DO UPDATE SET metadata = EXCLUDED.metadata, updated_at = NOW() RETURNING id`
          : `INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ($1, $2, $3, $4) RETURNING id`;
        try {
          await client.query(sql, [bucket, name, req.claims.sub, metadata]);
        } catch (e) {
          if (e.code === '23505') throw new ApiError(409, 'The file already exists', 'OBJECT_EXISTS');
          if (e.code === '42501') throw forbidden('You may not write to this location', '42501');
          throw e;
        }
        // Bytes last: if this throws, the metadata insert is rolled back
        await storage.put(key, body, contentType);
      });

      res.json({ Key: key, path: name, publicUrl: publicUrl(bucket, name) });
    })
  );

  r.delete('/object/:bucket/*', requireUser, wrap(async (req, res) => {
    const { bucket, name, key } = objectPath(req);
    const deleted = await db.asUser(req.claims, async (client) => {
      await allowStorageDelete(client);
      const { rowCount } = await client.query('DELETE FROM storage.objects WHERE bucket_id = $1 AND name = $2', [bucket, name]);
      if (rowCount) await storage.remove(key);
      return rowCount;
    });
    if (!deleted) throw notFound('File not found or not yours', 'OBJECT_NOT_FOUND');
    res.status(204).end();
  }));

  async function streamObject(res, key, cacheControl) {
    const obj = await storage.get(key);
    if (!obj) throw notFound('File not found', 'OBJECT_NOT_FOUND');
    res.set({
      'Content-Type': SAFE_TYPES.test(obj.contentType) ? obj.contentType : 'application/octet-stream',
      'Cache-Control': cacheControl,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      ...(obj.size ? { 'Content-Length': String(obj.size) } : {})
    });
    obj.stream.on('error', () => res.destroy());
    obj.stream.pipe(res);
  }

  r.post('/object/sign/:bucket/*', requireUser, express.json({ limit: '2kb' }), wrap(async (req, res) => {
    const { bucket, name, key } = objectPath(req);
    const expiresIn = Math.min(Math.max(Number(req.body?.expiresIn) || 300, 10), 3600);
    // Readable by THIS caller? (the storage.objects SELECT policies decide)
    const visible = await db.asUser(req.claims, async (client) => {
      const { rows } = await client.query('SELECT 1 FROM storage.objects WHERE bucket_id = $1 AND name = $2', [bucket, name]);
      return rows.length > 0;
    }, { readOnly: true });
    if (!visible) throw notFound('File not found', 'OBJECT_NOT_FOUND');
    const token = await tokens.signObjectUrl(key, expiresIn);
    const signedUrl = `${config.publicApiUrl}/v1/storage/sign/${bucket}/${name.split('/').map(encodeURIComponent).join('/')}?token=${encodeURIComponent(token)}`;
    res.json({ signedUrl, signedURL: signedUrl, expiresIn });
  }));

  r.get('/sign/:bucket/*', wrap(async (req, res) => {
    const { key } = objectPath(req);
    const granted = await tokens.verifyObjectUrl(req.query.token);
    if (!granted || granted !== key) throw forbidden('This link is invalid or has expired', 'SIGNED_URL_INVALID');
    await streamObject(res, key, 'private, no-store');
  }));

  r.get('/public/:bucket/*', wrap(async (req, res) => {
    const { bucket, name, key } = objectPath(req);
    // Visible to anonymous callers? (bucket public + storage.objects SELECT policy)
    const b = await getBucket(bucket);
    const visible = Boolean(b?.public) && await db.asUser({ role: 'anon' }, async (client) => {
      const { rows } = await client.query('SELECT 1 FROM storage.objects o WHERE o.bucket_id = $1 AND o.name = $2', [bucket, name]);
      return rows.length > 0;
    }, { readOnly: true });
    if (!visible) throw notFound('File not found', 'OBJECT_NOT_FOUND');

    if (config.storage.publicUrl) {
      return res.redirect(302, `${config.storage.publicUrl}/${key.split('/').map(encodeURIComponent).join('/')}`);
    }
    await streamObject(res, key, 'public, max-age=86400');
  }));

  return r;
}
