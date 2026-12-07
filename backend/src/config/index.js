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

/**
 * Browsers send Origin as scheme://host[:port], lower-case, no slash. People
 * paste "https://app.vercel.app/", quoted values or mixed case, which would
 * never match, so normalise each entry. Anything with a path is a mistake → null.
 */
export function normalizeOrigin(raw) {
  const s = String(raw).trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol) || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return null;
    return u.origin.toLowerCase();
  } catch (e) {
    return null;
  }
}

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: int(4000),
    HOST: str('0.0.0.0'),
    /** Public base URL of this API (used to build public file URLs) */
    PUBLIC_API_URL: str(''),
    /** Comma-separated browser origins allowed to call the API */
    CORS_ORIGINS: list('').transform((xs) => xs.map(normalizeOrigin).filter((x) => x !== '')),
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
    /** onscreen = no SMS: the API returns the code and the app shows it (any number can sign in). */
    SMS_PROVIDER: z.enum(['console', 'memory', 'onscreen', 'twilio', 'msg91', 'sns']).default('console'),
    SMS_SENDER_NAME: str('APEX'),
    TWILIO_ACCOUNT_SID: str(''),
    TWILIO_AUTH_TOKEN: str(''),
    TWILIO_FROM: str(''),
    TWILIO_MESSAGING_SERVICE_SID: str(''),
    MSG91_AUTH_KEY: str(''),
    MSG91_TEMPLATE_ID: str(''),
    AWS_REGION: str(''),

    // ---------------------------------------------------------------- web push
    WEB_PUSH_PUBLIC_KEY: str(''),
    WEB_PUSH_PRIVATE_KEY: str(''),
    WEB_PUSH_SUBJECT: str(''),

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
    /**
     * Optional: give an app bucket its own physical bucket, e.g.
     *   S3_BUCKET_MAP=avatars:apex-prod-avatars,documents:apex-prod-docs
     * Mapped buckets store "<path>" at the bucket root; unmapped ones go to
     * S3_BUCKET as "<app-bucket>/<path>". App bucket names (avatars) never change.
     */
    S3_BUCKET_MAP: str(''),

    // ---------------------------------------------------------------- scheduled jobs
    /** In-process scheduler (advisory-locked: one instance runs). false on scale-to-zero hosts; use `npm run jobs`. */
    JOBS_ENABLED: bool(true),
    JOBS_INTERVAL_SECONDS: z.coerce.number().int().min(30).max(86400).optional().default(300),

    // ---------------------------------------------------------------- payments
    /** none = payments off (pay at venue). Secrets stay here, server-side only. */
    /** mock = development/tests only (refused in production): behaves like a gateway, moves no money */
    PAYMENT_PROVIDER: z.enum(['none', 'razorpay', 'cashfree', 'stripe', 'mock']).default('none'),
    /** test = sandbox keys, live = real money. Checked against the key prefixes below. */
    PAYMENT_MODE: z.enum(['test', 'live']).default('test'),
    /** ISO 4217, amounts are handled in the smallest unit (paise for INR) */
    PAYMENT_CURRENCY: z.string().regex(/^[A-Z]{3}$/, 'must be a 3-letter ISO currency code, e.g. INR').default('INR'),
    /** Where the gateway sends the player back after checkout (the player app) */
    PAYMENT_RETURN_URL: str(''),
    RAZORPAY_KEY_ID: str(''), // public: rzp_test_… / rzp_live_…
    RAZORPAY_KEY_SECRET: str(''),
    RAZORPAY_WEBHOOK_SECRET: str(''),
    CASHFREE_APP_ID: str(''),
    CASHFREE_SECRET_KEY: str(''),
    STRIPE_SECRET_KEY: str(''), // sk_test_… / sk_live_…
    STRIPE_PUBLISHABLE_KEY: str(''), // public: pk_test_… / pk_live_…
    STRIPE_WEBHOOK_SECRET: str(''), // whsec_…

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
    if (c.CORS_ORIGINS.includes(null)) {
      fail('CORS_ORIGINS', 'each entry must be an origin like https://apex-app.vercel.app (no path)');
    }
    if (c.NODE_ENV === 'production') {
      if (c.OTP_FIXED_CODE) fail('OTP_FIXED_CODE', 'must be empty in production');
      if (c.PAYMENT_PROVIDER === 'mock') fail('PAYMENT_PROVIDER', 'mock is for development only');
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
    const hasWebPushPublicKey = Boolean(c.WEB_PUSH_PUBLIC_KEY);
    const hasWebPushPrivateKey = Boolean(c.WEB_PUSH_PRIVATE_KEY);
    if (hasWebPushPublicKey !== hasWebPushPrivateKey) {
      fail('WEB_PUSH_PUBLIC_KEY', 'WEB_PUSH_PUBLIC_KEY and WEB_PUSH_PRIVATE_KEY must be configured together');
    }
    if (hasWebPushPublicKey) {
      if (!/^[A-Za-z0-9_-]{80,100}$/.test(c.WEB_PUSH_PUBLIC_KEY)) fail('WEB_PUSH_PUBLIC_KEY', 'must be a base64url VAPID public key');
      if (!/^[A-Za-z0-9_-]{40,60}$/.test(c.WEB_PUSH_PRIVATE_KEY)) fail('WEB_PUSH_PRIVATE_KEY', 'must be a base64url VAPID private key');
      if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/i.test(c.WEB_PUSH_SUBJECT)) {
        fail('WEB_PUSH_SUBJECT', 'set a mailto: contact or HTTPS URL for VAPID');
      }
    }
    const bucketMap = parseBucketMap(c.S3_BUCKET_MAP);
    if (bucketMap === null) fail('S3_BUCKET_MAP', 'use app:physical pairs, e.g. avatars:apex-prod-avatars,documents:apex-prod-docs');
    if (c.STORAGE_DRIVER === 's3' && !c.S3_BUCKET && !(bucketMap && Object.keys(bucketMap).length)) {
      fail('S3_BUCKET', 'required for STORAGE_DRIVER=s3 (or map every bucket with S3_BUCKET_MAP)');
    }

    // Payments: the chosen gateway must be fully configured, and test/live keys
    // must match PAYMENT_MODE so staging can't charge real cards (or prod charge nobody).
    const live = c.PAYMENT_MODE === 'live';
    const needs = (keys) => keys.filter((k) => !c[k]).forEach((k) => fail(k, `required for PAYMENT_PROVIDER=${c.PAYMENT_PROVIDER}`));
    if (c.PAYMENT_PROVIDER !== 'none') {
      if (!c.PAYMENT_RETURN_URL) fail('PAYMENT_RETURN_URL', 'required when payments are on');
      if (c.NODE_ENV === 'production' && c.PAYMENT_RETURN_URL && !c.PAYMENT_RETURN_URL.startsWith('https://')) {
        fail('PAYMENT_RETURN_URL', 'must be https in production');
      }
    }
    if (c.PAYMENT_PROVIDER === 'razorpay') {
      needs(['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']);
      if (c.RAZORPAY_KEY_ID && !c.RAZORPAY_KEY_ID.startsWith(live ? 'rzp_live_' : 'rzp_test_')) {
        fail('RAZORPAY_KEY_ID', `PAYMENT_MODE=${c.PAYMENT_MODE} needs a ${live ? 'rzp_live_' : 'rzp_test_'} key`);
      }
    }
    if (c.PAYMENT_PROVIDER === 'cashfree') {
      // Cashfree signs webhooks with the secret key itself; sandbox vs production is PAYMENT_MODE
      needs(['CASHFREE_APP_ID', 'CASHFREE_SECRET_KEY']);
    }
    if (c.PAYMENT_PROVIDER === 'stripe') {
      needs(['STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'STRIPE_WEBHOOK_SECRET']);
      const want = live ? '_live_' : '_test_';
      if (c.STRIPE_SECRET_KEY && !c.STRIPE_SECRET_KEY.startsWith(`sk${want}`) && !c.STRIPE_SECRET_KEY.startsWith(`rk${want}`)) {
        fail('STRIPE_SECRET_KEY', `PAYMENT_MODE=${c.PAYMENT_MODE} needs an sk${want} (or restricted rk${want}) key`);
      }
      if (c.STRIPE_PUBLISHABLE_KEY && !c.STRIPE_PUBLISHABLE_KEY.startsWith(`pk${want}`)) {
        fail('STRIPE_PUBLISHABLE_KEY', `PAYMENT_MODE=${c.PAYMENT_MODE} needs a pk${want} key`);
      }
      if (c.STRIPE_WEBHOOK_SECRET && !c.STRIPE_WEBHOOK_SECRET.startsWith('whsec_')) fail('STRIPE_WEBHOOK_SECRET', 'must start with whsec_');
    }
    if (c.OTP_FIXED_CODE && !new RegExp(`^\\d{${c.OTP_LENGTH}}$`).test(c.OTP_FIXED_CODE)) {
      fail('OTP_FIXED_CODE', `must be ${c.OTP_LENGTH} digits`);
    }
  });

/** "avatars:apex-prod-avatars,docs:apex-docs" → { avatars: 'apex-prod-avatars', ... }; null if malformed */
function parseBucketMap(raw) {
  const out = {};
  for (const pair of String(raw || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = /^([a-z0-9][a-z0-9_-]{0,62}):([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])$/.exec(pair);
    if (!m) return null;
    out[m[1]] = m[2];
  }
  return out;
}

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
    webPush: {
      enabled: Boolean(c.WEB_PUSH_PUBLIC_KEY && c.WEB_PUSH_PRIVATE_KEY),
      publicKey: c.WEB_PUSH_PUBLIC_KEY,
      privateKey: c.WEB_PUSH_PRIVATE_KEY,
      subject: c.WEB_PUSH_SUBJECT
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
        prefix: c.S3_PREFIX,
        bucketMap: parseBucketMap(c.S3_BUCKET_MAP) || {}
      }
    },
    jobs: { enabled: c.JOBS_ENABLED, intervalSeconds: c.JOBS_INTERVAL_SECONDS },
    payments: {
      provider: c.PAYMENT_PROVIDER,
      enabled: c.PAYMENT_PROVIDER !== 'none',
      mode: c.PAYMENT_MODE,
      currency: c.PAYMENT_CURRENCY,
      returnUrl: c.PAYMENT_RETURN_URL,
      razorpay: { keyId: c.RAZORPAY_KEY_ID, keySecret: c.RAZORPAY_KEY_SECRET, webhookSecret: c.RAZORPAY_WEBHOOK_SECRET },
      cashfree: {
        appId: c.CASHFREE_APP_ID,
        secretKey: c.CASHFREE_SECRET_KEY,
        baseUrl: c.PAYMENT_MODE === 'live' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg'
      },
      stripe: { secretKey: c.STRIPE_SECRET_KEY, publishableKey: c.STRIPE_PUBLISHABLE_KEY, webhookSecret: c.STRIPE_WEBHOOK_SECRET },
      /** The ONLY payment values a browser may see (safe to return from an API endpoint) */
      publicKey: c.PAYMENT_PROVIDER === 'razorpay' ? c.RAZORPAY_KEY_ID : c.PAYMENT_PROVIDER === 'stripe' ? c.STRIPE_PUBLISHABLE_KEY : ''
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
