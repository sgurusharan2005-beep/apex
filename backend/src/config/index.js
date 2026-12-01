/**
 * Single source of runtime configuration.
 *
 * Everything that differs between Supabase / AWS / GCP / local lives in
 * environment variables (see .env.example). Switching provider = changing
 * these values, never code. Validated once at boot so a bad deploy fails fast
 * with a readable message instead of failing on the first request.
 */
import 'dotenv/config';
import { z } from 'zod';

const bool = (def) =>
  z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : v === true || /^(1|true|yes|on)$/i.test(String(v))));
const int = (def) => z.coerce.number().int().optional().default(def);
const str = (def) => z.string().optional().default(def);
const list = (def = '') =>
  z
    .string()
    .optional()
    .default(def)
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean));

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: int(4000),
    HOST: str('0.0.0.0'),
    /** Public base URL of this API (used to build public file URLs) */
    PUBLIC_API_URL: str(''),
    /** Comma-separated browser origins allowed to call the API */
    CORS_ORIGINS: list(''),
    /** Number of reverse proxies in front (load balancer = 1). Needed for correct client IPs. */
    TRUST_PROXY: int(1),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

    // ---------------------------------------------------------------- database
    /** Any Postgres 14+: Supabase, RDS, Aurora, Cloud SQL, AlloyDB, local */
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    /** Optional direct (non-pooled) URL for LISTEN/NOTIFY. Needed when DATABASE_URL is a transaction pooler (PgBouncer / Supabase :6543 / RDS Proxy). */
    DATABASE_LISTEN_URL: str(''),
    /** disable | require | verify-full */
    DATABASE_SSL: z.enum(['disable', 'require', 'verify-full']).default('disable'),
    /** PEM CA bundle (contents or file path) for verify-full, e.g. the RDS / Cloud SQL server CA */
    DATABASE_SSL_CA: str(''),
    DATABASE_POOL_MAX: int(10),
    DATABASE_STATEMENT_TIMEOUT_MS: int(8000),
    /** Max rows a single API read may return */
    DATABASE_MAX_ROWS: int(5000),

    // ---------------------------------------------------------------- tokens
    /** HS256 signing secret, >= 32 chars. Generate: node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))" */
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    /** Previous secret, still accepted for verification during a key rotation */
    JWT_SECRET_PREVIOUS: str(''),
    JWT_ISSUER: str('apex-api'),
    ACCESS_TOKEN_TTL_SECONDS: int(900),
    REFRESH_TOKEN_TTL_DAYS: int(30),
    /** Seconds an already-rotated refresh token is still accepted (parallel tabs) */
    REFRESH_REUSE_GRACE_SECONDS: int(30),

    // ---------------------------------------------------------------- OTP
    OTP_LENGTH: int(6),
    OTP_TTL_SECONDS: int(300),
    OTP_MAX_ATTEMPTS: int(5),
    OTP_RESEND_SECONDS: int(30),
    OTP_MAX_PER_HOUR: int(5),
    /** Country code used when a 10-digit local number is entered */
    DEFAULT_COUNTRY_CODE: str('91'),
    /** DEV/QA ONLY: every OTP is this code. Refused in production. */
    OTP_FIXED_CODE: str(''),

    // ---------------------------------------------------------------- SMS
    SMS_PROVIDER: z.enum(['console', 'memory', 'twilio', 'msg91', 'sns']).default('console'),
    SMS_SENDER_NAME: str('APEX'),
    TWILIO_ACCOUNT_SID: str(''),
    TWILIO_AUTH_TOKEN: str(''),
    TWILIO_FROM: str(''),
    TWILIO_MESSAGING_SERVICE_SID: str(''),
    MSG91_AUTH_KEY: str(''),
    MSG91_TEMPLATE_ID: str(''),
    AWS_REGION: str(''),

    // ---------------------------------------------------------------- storage
    /** local = disk (dev / single VM). s3 = any S3-compatible store: AWS S3, GCS (HMAC interop), Cloudflare R2, MinIO, Supabase Storage S3 */
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    STORAGE_LOCAL_DIR: str('./data/storage'),
    /** Optional CDN / bucket base URL for public files, e.g. https://cdn.apex.app. Default: served through this API. */
    STORAGE_PUBLIC_URL: str(''),
    STORAGE_MAX_UPLOAD_BYTES: int(5 * 1024 * 1024),
    S3_BUCKET: str(''),
    S3_REGION: str('us-east-1'),
    /** Leave empty for AWS. GCS: https://storage.googleapis.com · R2: https://<acct>.r2.cloudflarestorage.com · Supabase: https://<ref>.supabase.co/storage/v1/s3 */
    S3_ENDPOINT: str(''),
    /** Empty = use the default AWS credential chain (IAM role on ECS/EKS/EC2/Lambda) */
    S3_ACCESS_KEY_ID: str(''),
    S3_SECRET_ACCESS_KEY: str(''),
    S3_FORCE_PATH_STYLE: bool(false),
    /** Key prefix inside the bucket, e.g. "prod/" */
    S3_PREFIX: str(''),

    // ---------------------------------------------------------------- API surface
    /** Only Postgres functions with these prefixes are callable at /v1/rpc */
    RPC_ALLOWED_PREFIXES: list('rpc_,admin_'),
    /** Tables/views never exposed at /v1/db even if RLS allows */
    DATA_DENY_TABLES: list(''),
    SCHEMA_CACHE_TTL_SECONDS: int(300),

    // ---------------------------------------------------------------- abuse limits
    RATE_LIMIT_WINDOW_SECONDS: int(60),
    RATE_LIMIT_MAX: int(300),
    AUTH_RATE_LIMIT_MAX: int(20),
    REALTIME_MAX_CONNECTIONS_PER_USER: int(10),
    REALTIME_HEARTBEAT_SECONDS: int(25)
  })
  .superRefine((c, ctx) => {
    const fail = (path, message) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (c.NODE_ENV === 'production') {
      if (c.OTP_FIXED_CODE) fail('OTP_FIXED_CODE', 'must be empty in production');
      if (['console', 'memory'].includes(c.SMS_PROVIDER)) fail('SMS_PROVIDER', 'console/memory are for development only');
      if (!c.CORS_ORIGINS.length) fail('CORS_ORIGINS', 'set the allowed frontend origins in production');
      if (!c.PUBLIC_API_URL) fail('PUBLIC_API_URL', 'required in production');
      if (c.DATABASE_SSL === 'disable' && !/localhost|127\.0\.0\.1|\.internal|\/cloudsql\//.test(c.DATABASE_URL)) {
        fail('DATABASE_SSL', 'use require or verify-full for a remote database in production');
      }
    }
    if (c.SMS_PROVIDER === 'twilio' && !(c.TWILIO_ACCOUNT_SID && c.TWILIO_AUTH_TOKEN && (c.TWILIO_FROM || c.TWILIO_MESSAGING_SERVICE_SID))) {
      fail('SMS_PROVIDER', 'twilio needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM or TWILIO_MESSAGING_SERVICE_SID');
    }
    if (c.SMS_PROVIDER === 'msg91' && !(c.MSG91_AUTH_KEY && c.MSG91_TEMPLATE_ID)) {
      fail('SMS_PROVIDER', 'msg91 needs MSG91_AUTH_KEY and MSG91_TEMPLATE_ID');
    }
    if (c.SMS_PROVIDER === 'sns' && !c.AWS_REGION) fail('AWS_REGION', 'required for SMS_PROVIDER=sns');
    if (c.STORAGE_DRIVER === 's3' && !c.S3_BUCKET) fail('S3_BUCKET', 'required for STORAGE_DRIVER=s3');
    if (c.OTP_FIXED_CODE && !new RegExp(`^\\d{${c.OTP_LENGTH}}$`).test(c.OTP_FIXED_CODE)) {
      fail('OTP_FIXED_CODE', `must be ${c.OTP_LENGTH} digits`);
    }
  });

function load(env = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || 'config'}: ${i.message}`);
    const err = new Error(`Invalid configuration:\n${lines.join('\n')}`);
    err.code = 'CONFIG_INVALID';
    throw err;
  }
  const c = parsed.data;
  return Object.freeze({
    env: c.NODE_ENV,
    isProd: c.NODE_ENV === 'production',
    port: c.PORT,
    host: c.HOST,
    publicApiUrl: (c.PUBLIC_API_URL || `http://localhost:${c.PORT}`).replace(/\/+$/, ''),
    corsOrigins: c.CORS_ORIGINS,
    trustProxy: c.TRUST_PROXY,
    logLevel: c.LOG_LEVEL,
    db: {
      url: c.DATABASE_URL,
      listenUrl: c.DATABASE_LISTEN_URL || c.DATABASE_URL,
      ssl: c.DATABASE_SSL,
      sslCa: c.DATABASE_SSL_CA,
      poolMax: c.DATABASE_POOL_MAX,
      statementTimeoutMs: c.DATABASE_STATEMENT_TIMEOUT_MS,
      maxRows: c.DATABASE_MAX_ROWS
    },
    jwt: {
      secret: c.JWT_SECRET,
      previousSecret: c.JWT_SECRET_PREVIOUS,
      issuer: c.JWT_ISSUER,
      accessTtl: c.ACCESS_TOKEN_TTL_SECONDS,
      refreshTtlDays: c.REFRESH_TOKEN_TTL_DAYS,
      reuseGrace: c.REFRESH_REUSE_GRACE_SECONDS
    },
    otp: {
      length: c.OTP_LENGTH,
      ttl: c.OTP_TTL_SECONDS,
      maxAttempts: c.OTP_MAX_ATTEMPTS,
      resendSeconds: c.OTP_RESEND_SECONDS,
      maxPerHour: c.OTP_MAX_PER_HOUR,
      defaultCountryCode: c.DEFAULT_COUNTRY_CODE,
      fixedCode: c.OTP_FIXED_CODE
    },
    sms: {
      provider: c.SMS_PROVIDER,
      senderName: c.SMS_SENDER_NAME,
      twilio: { accountSid: c.TWILIO_ACCOUNT_SID, authToken: c.TWILIO_AUTH_TOKEN, from: c.TWILIO_FROM, messagingServiceSid: c.TWILIO_MESSAGING_SERVICE_SID },
      msg91: { authKey: c.MSG91_AUTH_KEY, templateId: c.MSG91_TEMPLATE_ID },
      sns: { region: c.AWS_REGION }
    },
    storage: {
      driver: c.STORAGE_DRIVER,
      localDir: c.STORAGE_LOCAL_DIR,
      publicUrl: c.STORAGE_PUBLIC_URL.replace(/\/+$/, ''),
      maxUploadBytes: c.STORAGE_MAX_UPLOAD_BYTES,
      s3: {
        bucket: c.S3_BUCKET,
        region: c.S3_REGION,
        endpoint: c.S3_ENDPOINT,
        accessKeyId: c.S3_ACCESS_KEY_ID,
        secretAccessKey: c.S3_SECRET_ACCESS_KEY,
        forcePathStyle: c.S3_FORCE_PATH_STYLE,
        prefix: c.S3_PREFIX
      }
    },
    api: {
      rpcPrefixes: c.RPC_ALLOWED_PREFIXES,
      denyTables: c.DATA_DENY_TABLES,
      schemaCacheTtl: c.SCHEMA_CACHE_TTL_SECONDS
    },
    limits: {
      windowSeconds: c.RATE_LIMIT_WINDOW_SECONDS,
      max: c.RATE_LIMIT_MAX,
      authMax: c.AUTH_RATE_LIMIT_MAX,
      realtimePerUser: c.REALTIME_MAX_CONNECTIONS_PER_USER,
      heartbeatSeconds: c.REALTIME_HEARTBEAT_SECONDS
    }
  });
}

export { load as loadConfig };
