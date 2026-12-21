/**
 * Object storage behind one interface:
 *   put(key, buffer, contentType) · get(key) → { stream, contentType, size } | null · remove(key) · ping()
 *
 *   STORAGE_DRIVER=local  files on disk (dev, single VM, or a mounted volume)
 *   STORAGE_DRIVER=s3     any S3-compatible store, chosen by S3_ENDPOINT:
 *                          AWS S3 (empty endpoint, IAM role) · GCP Cloud Storage (https://storage.googleapis.com + HMAC keys)
 *                          Cloudflare R2 · MinIO · Supabase Storage S3 endpoint
 *
 * One S3-protocol driver covers AWS, GCP and Supabase, so moving clouds is a
 * config change. App keys look like "<app-bucket>/<path>", e.g. "avatars/<uid>/a.jpg".
 * Where that lands (env only):
 *   S3_BUCKET_MAP=avatars:apex-prod-avatars  → bucket apex-prod-avatars, key "<S3_PREFIX><uid>/a.jpg"
 *   otherwise                                → bucket S3_BUCKET,          key "<S3_PREFIX>avatars/<uid>/a.jpg"
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

function safeKey(key) {
  const k = String(key);
  if (!k || k.includes('\0') || k.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) {
    throw new Error('Invalid object key');
  }
  return k;
}

function localDriver(cfg) {
  // Local disk mirrors the S3 layout: <STORAGE_LOCAL_DIR>/<app-bucket>/<path>
  const root = path.resolve(cfg.localDir);
  const fileFor = (key) => {
    const file = path.resolve(root, safeKey(key));
    if (!file.startsWith(root + path.sep)) throw new Error('Invalid object key');
    return file;
  };
  return {
    name: 'local',
    async put(key, buf, contentType) {
      const file = fileFor(key);
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, buf);
      await fsp.writeFile(file + '.meta.json', JSON.stringify({ contentType }));
    },
    async get(key) {
      const file = fileFor(key);
      try {
        const stat = await fsp.stat(file);
        let contentType = 'application/octet-stream';
        try {
          contentType = JSON.parse(await fsp.readFile(file + '.meta.json', 'utf8')).contentType || contentType;
        } catch (e) {}
        return { stream: fs.createReadStream(file), contentType, size: stat.size };
      } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    },
    async remove(key) {
      const file = fileFor(key);
      await fsp.rm(file, { force: true });
      await fsp.rm(file + '.meta.json', { force: true });
    },
    async ping() {
      await fsp.mkdir(root, { recursive: true });
      await fsp.access(root, fs.constants.W_OK);
    }
  };
}

function s3Driver(cfg) {
  const s3cfg = cfg.s3;
  let sdk;
  let client;
  const load = async () => {
    if (!client) {
      sdk = await import('@aws-sdk/client-s3');
      client = new sdk.S3Client({
        region: s3cfg.region,
        ...(s3cfg.endpoint ? { endpoint: s3cfg.endpoint } : {}),
        forcePathStyle: s3cfg.forcePathStyle,
        // Empty keys → default AWS credential chain (IAM task/instance role)
        ...(s3cfg.accessKeyId ? { credentials: { accessKeyId: s3cfg.accessKeyId, secretAccessKey: s3cfg.secretAccessKey } } : {})
      });
    }
    return { sdk, client };
  };
  /** App key → { Bucket, Key } on the provider */
  const locate = (key) => {
    const clean = safeKey(key);
    const slash = clean.indexOf('/');
    const appBucket = slash > 0 ? clean.slice(0, slash) : '';
    const mapped = appBucket && s3cfg.bucketMap?.[appBucket];
    if (mapped) return { Bucket: mapped, Key: s3cfg.prefix + clean.slice(slash + 1) };
    if (!s3cfg.bucket) throw new Error(`No physical bucket for "${appBucket}": set S3_BUCKET or add it to S3_BUCKET_MAP`);
    return { Bucket: s3cfg.bucket, Key: s3cfg.prefix + clean };
  };
  return {
    name: 's3',
    async put(key, buf, contentType) {
      const { sdk, client } = await load();
      await client.send(new sdk.PutObjectCommand({ ...locate(key), Body: buf, ContentType: contentType, CacheControl: 'public, max-age=31536000, immutable' }));
    },
    async get(key) {
      const { sdk, client } = await load();
      try {
        const out = await client.send(new sdk.GetObjectCommand(locate(key)));
        return { stream: out.Body, contentType: out.ContentType || 'application/octet-stream', size: out.ContentLength };
      } catch (e) {
        if (e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404) return null;
        throw e;
      }
    },
    async remove(key) {
      const { sdk, client } = await load();
      await client.send(new sdk.DeleteObjectCommand(locate(key)));
    },
    /** Every physical bucket in use must be reachable with these credentials */
    async ping() {
      const { sdk, client } = await load();
      const buckets = new Set([s3cfg.bucket, ...Object.values(s3cfg.bucketMap || {})].filter(Boolean));
      for (const Bucket of buckets) await client.send(new sdk.HeadBucketCommand({ Bucket }));
    },
    /** Where an app key is stored (for diagnostics / migration tooling) */
    describe: (key) => locate(key)
  };
}

export function createStorage(storageConfig) {
  if (storageConfig.driver === 'local') return localDriver(storageConfig);
  if (storageConfig.driver === 's3') return s3Driver(storageConfig);
  throw new Error(`Unknown STORAGE_DRIVER "${storageConfig.driver}"`);
}
