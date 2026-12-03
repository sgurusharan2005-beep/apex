/**
 * The S3 storage driver, through the REAL AWS SDK, against an in-process
 * S3-compatible server. This is the code path production uses for AWS S3,
 * GCP Cloud Storage (S3 interop), Cloudflare R2, MinIO and Supabase Storage,
 * so it must be proven before a cloud move, not after.
 *
 * Checks: upload/download/delete round trip, content type kept, missing
 * object → null, S3_PREFIX, S3_BUCKET_MAP routing an app bucket to its own
 * physical bucket, and ping() failing when a configured bucket doesn't exist.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createStorage } from '../src/providers/storage.js';
import { loadConfig } from '../src/config/index.js';

// ------------------------------------------------------------ fake S3 (path-style)
const store = new Map(); // "bucket/key" -> { body, type }
const buckets = new Set(['apex-media', 'apex-avatars']);
let server;
let endpoint;

/** aws-chunked bodies: "<hex>;chunk-signature=…\r\n<data>\r\n … 0\r\n<trailers>" */
function decodeAwsChunked(buf) {
  const out = [];
  let i = 0;
  for (;;) {
    const eol = buf.indexOf('\r\n', i);
    const size = parseInt(buf.slice(i, eol).toString().split(';')[0], 16);
    if (!size) break;
    out.push(buf.slice(eol + 2, eol + 2 + size));
    i = eol + 2 + size + 2;
  }
  return Buffer.concat(out);
}

before(async () => {
  server = http.createServer((req, res) => {
    const [bucket, ...rest] = decodeURIComponent(req.url.split('?')[0]).slice(1).split('/');
    const key = rest.join('/');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (!buckets.has(bucket)) {
        res.writeHead(404, { 'Content-Type': 'application/xml' });
        return res.end('<Error><Code>NoSuchBucket</Code></Error>');
      }
      if (req.method === 'HEAD' && !key) return res.writeHead(200).end();
      const id = `${bucket}/${key}`;
      if (req.method === 'PUT') {
        let body = Buffer.concat(chunks);
        if (/aws-chunked/.test(req.headers['content-encoding'] || '') || req.headers['x-amz-decoded-content-length']) body = decodeAwsChunked(body);
        store.set(id, { body, type: req.headers['content-type'] });
        return res.writeHead(200, { ETag: '"etag"' }).end();
      }
      if (req.method === 'GET') {
        const o = store.get(id);
        if (!o) {
          res.writeHead(404, { 'Content-Type': 'application/xml' });
          return res.end('<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>');
        }
        res.writeHead(200, { 'Content-Type': o.type, 'Content-Length': o.body.length });
        return res.end(o.body);
      }
      if (req.method === 'DELETE') {
        store.delete(id);
        return res.writeHead(204).end();
      }
      res.writeHead(400).end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  endpoint = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const s3 = (extra = {}) =>
  createStorage(
    loadConfig({
      DATABASE_URL: 'postgres://x@localhost/x',
      JWT_SECRET: 'storage-test-secret-storage-test-1234',
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: endpoint,
      S3_REGION: 'us-east-1',
      S3_FORCE_PATH_STYLE: 'true',
      S3_ACCESS_KEY_ID: 'test',
      S3_SECRET_ACCESS_KEY: 'test',
      S3_BUCKET: 'apex-media',
      ...extra
    }).storage
  );

const read = async (obj) => {
  const parts = [];
  for await (const c of obj.stream) parts.push(Buffer.from(c));
  return Buffer.concat(parts);
};

test('s3 driver: round trip through the real AWS SDK', async () => {
  const st = s3();
  const img = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);
  await st.ping();
  await st.put('avatars/u1/a.jpg', img, 'image/jpeg');
  assert.ok(store.has('apex-media/avatars/u1/a.jpg'), 'unmapped app bucket → S3_BUCKET/<app-bucket>/<path>');
  const got = await st.get('avatars/u1/a.jpg');
  assert.equal(got.contentType, 'image/jpeg');
  assert.deepEqual(await read(got), img);
  assert.equal(await st.get('avatars/u1/missing.jpg'), null, 'missing object → null, not an exception');
  await st.remove('avatars/u1/a.jpg');
  assert.equal(store.has('apex-media/avatars/u1/a.jpg'), false);
  assert.throws(() => st.describe('avatars/../etc/passwd'), /Invalid object key/);
});

test('s3 driver: S3_PREFIX and S3_BUCKET_MAP decide where files land (env only)', async () => {
  const st = s3({ S3_PREFIX: 'prod/', S3_BUCKET_MAP: 'avatars:apex-avatars' });
  await st.ping();
  await st.put('avatars/u2/b.jpg', Buffer.from('jpg'), 'image/jpeg');
  await st.put('documents/u2/terms.pdf', Buffer.from('%PDF'), 'application/pdf');
  assert.ok(store.has('apex-avatars/prod/u2/b.jpg'), 'mapped app bucket → its own physical bucket, no app-bucket prefix');
  assert.ok(store.has('apex-media/prod/documents/u2/terms.pdf'), 'unmapped → default bucket under the prefix');
  assert.deepEqual(st.describe('avatars/u2/b.jpg'), { Bucket: 'apex-avatars', Key: 'prod/u2/b.jpg' });
  assert.equal((await read(await st.get('documents/u2/terms.pdf'))).toString(), '%PDF');
});

test('s3 driver: ping fails when a configured bucket does not exist', async () => {
  await assert.rejects(() => s3({ S3_BUCKET_MAP: 'avatars:no-such-bucket' }).ping());
  await assert.rejects(() => s3({ S3_BUCKET: 'missing-bucket' }).ping());
});

test('config: malformed S3_BUCKET_MAP is refused at startup', () => {
  assert.throws(() => s3({ S3_BUCKET_MAP: 'avatars=apex-avatars' }), /S3_BUCKET_MAP/);
  assert.throws(() => s3({ S3_BUCKET_MAP: 'Avatars:UPPER_CASE' }), /S3_BUCKET_MAP/);
});
