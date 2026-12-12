/**
 * Authentication owned by the backend (no hosted auth service required).
 *
 *   Players: phone + SMS OTP   → requestOtp() / verifyOtp()
 *   Admins:  email + password  → passwordLogin()   (accounts made with `npm run admin:create`)
 *   Both:    refresh()  rotate the refresh token · logout()  revoke the session
 *
 * Identities live in auth.users (the FK target of the whole schema; on
 * Supabase that is Supabase's own table, elsewhere migration 000 creates it).
 * Inserting a user fires the existing on_auth_user_created trigger, which
 * creates the profile row, exactly as Supabase sign-up did.
 */
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { ApiError, badRequest, unauthorized, tooMany } from '../../lib/errors.js';
import { hmac, numericCode, randomToken, safeEqual, sha256, normalizePhone } from '../../lib/security.js';
import { maskPhone } from '../../lib/logger.js';
import { newSecret, matchStep, otpauthUrl, base32Encode } from '../../lib/totp.js';

const MFA_MAX_FAILS = 5;            // wrong codes in a row before a pause
const MFA_LOCK_MINUTES = 15;
const RECOVERY_CODE_COUNT = 10;
const normRecovery = (c) => String(c || '').toUpperCase().replace(/[\s-]/g, '');
const newRecoveryCode = () => base32Encode(crypto.randomBytes(7)).slice(0, 10).replace(/^(.{5})/, '$1-');

// Compared against when the email doesn't exist, so timing doesn't reveal accounts
const DUMMY_HASH = bcrypt.hashSync('apex-timing-equaliser', 10);

const USER_COLUMNS = 'id, phone, email, created_at, last_sign_in_at, banned_until, deleted_at';

function publicUser(u) {
  return {
    id: u.id,
    aud: 'authenticated',
    role: 'authenticated',
    phone: u.phone || '',
    email: u.email || '',
    created_at: u.created_at,
    last_sign_in_at: u.last_sign_in_at
  };
}

function assertActive(u) {
  if (u.deleted_at) throw unauthorized('This account no longer exists', 'USER_DELETED');
  if (u.banned_until && new Date(u.banned_until) > new Date()) throw new ApiError(403, 'This account is blocked', 'USER_BANNED');
}

export function createAuthService({ db, sms, tokens, config, logger }) {
  const otpCfg = config.otp;
  const codeHash = (phone, code) => hmac(config.jwt.secret, `otp:${phone}:${code}`);

  async function issueSession(client, user, method, meta) {
    const refreshToken = randomToken(32);
    const { rows } = await client.query(
      `INSERT INTO apex_auth.sessions (user_id, refresh_token_hash, auth_method, user_agent, ip, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + make_interval(days => $6)) RETURNING id`,
      [user.id, sha256(refreshToken), method, meta.userAgent?.slice(0, 300) || null, meta.ip || null, config.jwt.refreshTtlDays]
    );
    return buildResponse(user, rows[0].id, method, refreshToken);
  }

  async function buildResponse(user, sessionId, method, refreshToken, aal = 'aal1') {
    const access = await tokens.sign({ user, sessionId, method, aal });
    return {
      access_token: access.token,
      token_type: 'bearer',
      expires_in: access.expiresIn,
      expires_at: access.expiresAt,
      refresh_token: refreshToken,
      user: publicUser(user)
    };
  }

  // ---------------------------------------------------------------- OTP

  async function requestOtp(rawPhone, meta = {}) {
    const phone = normalizePhone(rawPhone, otpCfg.defaultCountryCode);
    if (!phone) throw badRequest('Enter a valid mobile number', 'INVALID_PHONE');

    const code = otpCfg.fixedCode || numericCode(otpCfg.length);
    await db.asService(async (client) => {
      // Serialise per phone so parallel requests can't bypass the limits
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`otp:${phone}`]);
      const { rows } = await client.query(
        `SELECT count(*)::int AS last_hour,
                coalesce(extract(epoch FROM NOW() - max(created_at)), 1e9)::int AS since_last
         FROM apex_auth.otp_challenges WHERE phone = $1 AND created_at > NOW() - interval '1 hour'`,
        [phone]
      );
      if (rows[0].since_last < otpCfg.resendSeconds) {
        throw tooMany(`Please wait ${otpCfg.resendSeconds - rows[0].since_last}s before requesting another code`, 'OTP_RESEND_TOO_SOON');
      }
      if (rows[0].last_hour >= otpCfg.maxPerHour) throw tooMany('Too many codes requested. Try again in an hour.', 'OTP_HOURLY_LIMIT');

      // Only the newest code is valid
      await client.query('UPDATE apex_auth.otp_challenges SET consumed_at = NOW() WHERE phone = $1 AND consumed_at IS NULL', [phone]);
      await client.query(
        `INSERT INTO apex_auth.otp_challenges (phone, code_hash, expires_at, request_ip)
         VALUES ($1, $2, NOW() + make_interval(secs => $3), $4)`,
        [phone, codeHash(phone, code), otpCfg.ttl, meta.ip || null]
      );
      // Housekeeping: drop day-old challenges (cheap, indexed)
      await client.query(`DELETE FROM apex_auth.otp_challenges WHERE expires_at < NOW() - interval '1 day'`);
    });

    try {
      await sms.send({ to: phone, code, body: `${code} is your ${config.sms.senderName} verification code. It expires in ${Math.round(otpCfg.ttl / 60)} minutes. Do not share it.` });
    } catch (err) {
      logger.error('otp sms failed', { err, phone: maskPhone(phone), provider: sms.name });
      throw new ApiError(502, 'Could not send the SMS. Please try again.', 'SMS_FAILED');
    }
    logger.info('otp sent', { phone: maskPhone(phone), provider: sms.name });
    // On-screen mode: the app shows the code instead of an SMS delivering it
    return sms.onscreen ? { phone, code } : { phone };
  }

  async function verifyOtp(rawPhone, rawCode, meta = {}) {
    const phone = normalizePhone(rawPhone, otpCfg.defaultCountryCode);
    const code = String(rawCode || '').trim();
    if (!phone || !/^\d{4,8}$/.test(code)) throw badRequest('Enter the code from the SMS', 'INVALID_OTP');

    // Two steps so a wrong attempt is committed even though we reject it
    const outcome = await db.asService(async (client) => {
      const { rows } = await client.query(
        `SELECT id, code_hash, attempts FROM apex_auth.otp_challenges
         WHERE phone = $1 AND consumed_at IS NULL AND expires_at > NOW()
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [phone]
      );
      const ch = rows[0];
      if (!ch) return { error: badRequest('The code has expired. Request a new one.', 'OTP_EXPIRED') };
      if (ch.attempts >= otpCfg.maxAttempts) {
        await client.query('UPDATE apex_auth.otp_challenges SET consumed_at = NOW() WHERE id = $1', [ch.id]);
        return { error: tooMany('Too many wrong attempts. Request a new code.', 'OTP_TOO_MANY_ATTEMPTS') };
      }
      if (!safeEqual(ch.code_hash, codeHash(phone, code))) {
        await client.query('UPDATE apex_auth.otp_challenges SET attempts = attempts + 1 WHERE id = $1', [ch.id]);
        return { error: badRequest('Incorrect code', 'OTP_INVALID') };
      }
      await client.query('UPDATE apex_auth.otp_challenges SET consumed_at = NOW() WHERE id = $1', [ch.id]);

      // Find or create the identity (insert fires the profile-creation trigger)
      let user = (await client.query(`SELECT ${USER_COLUMNS} FROM auth.users WHERE phone = $1`, [phone])).rows[0];
      if (!user) {
        user = (
          await client.query(
            `INSERT INTO auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at, last_sign_in_at)
             VALUES (gen_random_uuid(), 'authenticated', 'authenticated', $1, NOW(), '{"provider":"phone","providers":["phone"]}'::jsonb, '{}'::jsonb, NOW(), NOW(), NOW())
             RETURNING ${USER_COLUMNS}`,
            [phone]
          )
        ).rows[0];
        logger.info('user created', { userId: user.id, method: 'otp' });
      } else {
        assertActive(user);
        await client.query('UPDATE auth.users SET last_sign_in_at = NOW(), updated_at = NOW() WHERE id = $1', [user.id]);
      }
      return { session: await issueSession(client, user, 'otp', meta) };
    });
    if (outcome.error) throw outcome.error;
    return outcome.session;
  }

  // ---------------------------------------------------------------- password

  async function passwordLogin(rawEmail, password, meta = {}) {
    const email = String(rawEmail || '').trim().toLowerCase();
    if (!email || !password) throw badRequest('Email and password are required', 'INVALID_CREDENTIALS');
    return db.asService(async (client) => {
      const { rows } = await client.query(
        `SELECT ${USER_COLUMNS}, encrypted_password FROM auth.users WHERE lower(email) = $1 AND deleted_at IS NULL LIMIT 1`,
        [email]
      );
      const user = rows[0];
      const ok = await bcrypt.compare(String(password), user?.encrypted_password || DUMMY_HASH);
      if (!user || !user.encrypted_password || !ok) throw new ApiError(400, 'Invalid login credentials', 'INVALID_CREDENTIALS');
      assertActive(user);
      await client.query('UPDATE auth.users SET last_sign_in_at = NOW(), updated_at = NOW() WHERE id = $1', [user.id]);
      return issueSession(client, user, 'password', meta);
    });
  }

  // ---------------------------------------------------------------- refresh / logout

  async function refresh(refreshToken, meta = {}) {
    if (typeof refreshToken !== 'string' || refreshToken.length < 20) throw unauthorized('Invalid refresh token', 'REFRESH_INVALID');
    const hash = sha256(refreshToken);
    const outcome = await db.asService(async (client) => {
      let { rows } = await client.query(
        `SELECT s.*, (s.previous_token_hash = $1) AS is_previous FROM apex_auth.sessions s
         WHERE (s.refresh_token_hash = $1 OR s.previous_token_hash = $1) FOR UPDATE`,
        [hash]
      );
      const s = rows[0];
      if (!s || s.revoked_at || new Date(s.expires_at) <= new Date()) return { error: unauthorized('Session ended. Please sign in again.', 'REFRESH_INVALID') };

      if (s.is_previous) {
        const age = (Date.now() - new Date(s.rotated_at).getTime()) / 1000;
        if (age > config.jwt.reuseGrace) {
          // An old token came back long after rotation: assume theft, end the session.
          await client.query(`UPDATE apex_auth.sessions SET revoked_at = NOW(), revoked_reason = 'refresh_token_reuse' WHERE id = $1`, [s.id]);
          logger.warn('refresh token reuse detected, session revoked', { sessionId: s.id, userId: s.user_id });
          return { error: unauthorized('Session ended. Please sign in again.', 'REFRESH_REUSED') };
        }
      }

      const user = (await client.query(`SELECT ${USER_COLUMNS} FROM auth.users WHERE id = $1`, [s.user_id])).rows[0];
      if (!user) return { error: unauthorized('Session ended. Please sign in again.', 'REFRESH_INVALID') };
      try {
        assertActive(user);
      } catch (e) {
        await client.query(`UPDATE apex_auth.sessions SET revoked_at = NOW(), revoked_reason = 'user_blocked' WHERE id = $1`, [s.id]);
        return { error: e };
      }

      const next = randomToken(32);
      await client.query(
        `UPDATE apex_auth.sessions SET previous_token_hash = refresh_token_hash, refresh_token_hash = $2,
                rotated_at = NOW(), last_used_at = NOW(), ip = coalesce($3, ip) WHERE id = $1`,
        [s.id, sha256(next), meta.ip || null]
      );
      return { session: await buildResponse(user, s.id, s.auth_method, next, s.aal) };
    });
    if (outcome.error) throw outcome.error;
    return outcome.session;
  }

  async function logout(sessionId) {
    if (!sessionId) return;
    await db.query(`UPDATE apex_auth.sessions SET revoked_at = NOW(), revoked_reason = 'logout' WHERE id = $1 AND revoked_at IS NULL`, [sessionId]);
  }

  async function getUser(userId) {
    const { rows } = await db.query(`SELECT ${USER_COLUMNS} FROM auth.users WHERE id = $1`, [userId]);
    if (!rows[0]) throw unauthorized('User not found', 'USER_NOT_FOUND');
    assertActive(rows[0]);
    return publicUser(rows[0]);
  }

  /** Used by the admin CLI: create or update an email/password identity */
  async function upsertPasswordUser(email, password) {
    const normalized = String(email).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)) throw badRequest('Invalid email');
    if (String(password).length < 12) throw badRequest('Password must be at least 12 characters');
    const hash = await bcrypt.hash(String(password), 12);
    return db.asService(async (client) => {
      const existing = (await client.query('SELECT id FROM auth.users WHERE lower(email) = $1', [normalized])).rows[0];
      if (existing) {
        await client.query('UPDATE auth.users SET encrypted_password = $2, updated_at = NOW() WHERE id = $1', [existing.id, hash]);
        await client.query(`UPDATE apex_auth.sessions SET revoked_at = NOW(), revoked_reason = 'password_changed' WHERE user_id = $1 AND revoked_at IS NULL`, [existing.id]);
        await supabaseLoginCompat(client, existing.id);
        return { id: existing.id, created: false };
      }
      const { rows } = await client.query(
        `INSERT INTO auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
         VALUES (gen_random_uuid(), 'authenticated', 'authenticated', $1, $2, NOW(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, NOW(), NOW())
         RETURNING id`,
        [normalized, hash]
      );
      await supabaseLoginCompat(client, rows[0].id);
      return { id: rows[0].id, created: true };
    });
  }

  /**
   * On a Supabase database, Supabase's own password login (GoTrue) only finds a
   * user whose instance_id is the zero UUID, whose token columns are '' (not
   * NULL), and who has an 'email' identity. Our login doesn't need any of it,
   * but the same account must work in both while apps move to this API.
   * A plain Postgres (000_platform_compat) has none of these: nothing to do.
   */
  async function supabaseLoginCompat(client, userId) {
    const cols = new Set((await client.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'auth' AND table_name = 'users' AND is_generated = 'NEVER'`
    )).rows.map((r) => r.column_name));
    if (!cols.has('instance_id')) return;
    const tokens = ['confirmation_token', 'recovery_token', 'email_change', 'email_change_token_new',
      'email_change_token_current', 'phone_change', 'phone_change_token', 'reauthentication_token'].filter((c) => cols.has(c));
    await client.query(
      `UPDATE auth.users SET instance_id = coalesce(instance_id, '00000000-0000-0000-0000-000000000000'::uuid)
         ${tokens.map((c) => `, ${c} = coalesce(${c}, '')`).join('')}
       WHERE id = $1`,
      [userId]
    );
    if ((await client.query(`SELECT to_regclass('auth.identities') AS t`)).rows[0].t) {
      await client.query(
        `INSERT INTO auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
         SELECT u.id::text, u.id, jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true, 'phone_verified', false),
                'email', NOW(), NOW(), NOW()
           FROM auth.users u
          WHERE u.id = $1 AND NOT EXISTS (SELECT 1 FROM auth.identities i WHERE i.user_id = u.id AND i.provider = 'email')`,
        [userId]
      );
    }
  }

  // ---------------------------------------------------------------- two-step verification (admins)
  //
  // Password → session at aal1. A code from an authenticator app (or a one-time
  // backup code) upgrades that same session to aal2. The database grants admin
  // powers only to aal2 sessions (migration 021), so this is enforced server-side.

  async function isAdminUser(client, userId) {
    const { rows } = await client.query('SELECT 1 FROM public.admin_users WHERE user_id = $1 AND is_active', [userId]);
    return rows.length > 0;
  }

  async function mfaStatus(claims) {
    return db.asService(async (client) => {
      const f = (await client.query('SELECT status FROM apex_auth.mfa_factors WHERE user_id = $1', [claims.sub])).rows[0];
      const unused = (await client.query('SELECT count(*)::int AS n FROM apex_auth.mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [claims.sub])).rows[0].n;
      return {
        enrolled: f?.status === 'active',
        aal: claims.aal === 'aal2' ? 'aal2' : 'aal1',
        required: await isAdminUser(client, claims.sub),
        recovery_codes_left: f?.status === 'active' ? unused : 0
      };
    });
  }

  /** Start setup: a new secret + QR code. Refused once set up (reset with the admin CLI). */
  async function mfaEnroll(claims) {
    return db.asService(async (client) => {
      const user = (await client.query(`SELECT ${USER_COLUMNS} FROM auth.users WHERE id = $1`, [claims.sub])).rows[0];
      if (!user) throw unauthorized('User not found', 'USER_NOT_FOUND');
      assertActive(user);
      const f = (await client.query('SELECT status FROM apex_auth.mfa_factors WHERE user_id = $1 FOR UPDATE', [claims.sub])).rows[0];
      if (f?.status === 'active') throw new ApiError(409, 'Two-step verification is already set up for this account.', 'MFA_ALREADY_ENROLLED');
      const secret = newSecret();
      await client.query(
        `INSERT INTO apex_auth.mfa_factors (user_id, secret, status) VALUES ($1, $2, 'pending')
         ON CONFLICT (user_id) DO UPDATE SET secret = EXCLUDED.secret, status = 'pending', last_used_step = NULL,
           failed_attempts = 0, locked_until = NULL, created_at = NOW(), verified_at = NULL`,
        [claims.sub, secret]
      );
      const url = otpauthUrl({ secret, account: user.email || user.phone || user.id, issuer: 'APEX Admin' });
      const qr = await QRCode.toDataURL(url, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
      return { secret, otpauth_url: url, qr_code: qr };
    });
  }

  /**
   * Check a 6-digit app code or a backup code. On success the current session becomes
   * aal2 and a new session (tokens) is returned; the first success also activates
   * the factor and returns the backup codes, shown once.
   */
  async function mfaVerify(claims, rawCode, meta = {}) {
    const code = String(rawCode || '').trim();
    if (!code) throw badRequest('Enter the 6-digit code from your authenticator app', 'MFA_CODE_REQUIRED');
    const outcome = await db.asService(async (client) => {
      const f = (await client.query('SELECT * FROM apex_auth.mfa_factors WHERE user_id = $1 FOR UPDATE', [claims.sub])).rows[0];
      if (!f) return { error: badRequest('Set up two-step verification first', 'MFA_NOT_ENROLLED') };
      if (f.locked_until && new Date(f.locked_until) > new Date()) {
        const mins = Math.ceil((new Date(f.locked_until) - Date.now()) / 60000);
        return { error: tooMany(`Too many wrong codes. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, 'MFA_LOCKED') };
      }
      const s = (await client.query(
        'SELECT id, auth_method FROM apex_auth.sessions WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > NOW() FOR UPDATE',
        [claims.session_id, claims.sub]
      )).rows[0];
      if (!s) return { error: unauthorized('Session ended. Please sign in again.', 'SESSION_INVALID') };

      let step = null;
      let usedRecovery = false;
      if (/^\d{6}$/.test(code.replace(/\s/g, ''))) {
        step = matchStep(f.secret, code, { lastUsedStep: f.last_used_step });
      } else if (f.status === 'active' && normRecovery(code).length === 10) {
        const hit = (await client.query(
          'UPDATE apex_auth.mfa_recovery_codes SET used_at = NOW() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id',
          [claims.sub, sha256(normRecovery(code))]
        )).rows[0];
        usedRecovery = Boolean(hit);
      }
      if (step == null && !usedRecovery) {
        const fails = f.failed_attempts + 1;
        if (fails >= MFA_MAX_FAILS) {
          await client.query(`UPDATE apex_auth.mfa_factors SET failed_attempts = 0, locked_until = NOW() + make_interval(mins => $2) WHERE user_id = $1`, [claims.sub, MFA_LOCK_MINUTES]);
          logger.warn('mfa locked after wrong codes', { userId: claims.sub });
          return { error: tooMany(`Too many wrong codes. Try again in ${MFA_LOCK_MINUTES} minutes.`, 'MFA_LOCKED') };
        }
        await client.query('UPDATE apex_auth.mfa_factors SET failed_attempts = $2 WHERE user_id = $1', [claims.sub, fails]);
        return { error: badRequest('That code is not right. Check the app and try again.', 'MFA_CODE_INVALID') };
      }

      let recoveryCodes = null;
      await client.query(
        `UPDATE apex_auth.mfa_factors SET failed_attempts = 0, locked_until = NULL,
           last_used_step = coalesce($2, last_used_step) WHERE user_id = $1`,
        [claims.sub, step]
      );
      if (f.status === 'pending') {
        await client.query(`UPDATE apex_auth.mfa_factors SET status = 'active', verified_at = NOW() WHERE user_id = $1`, [claims.sub]);
        await client.query('DELETE FROM apex_auth.mfa_recovery_codes WHERE user_id = $1', [claims.sub]);
        recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
        for (const rc of recoveryCodes) {
          await client.query('INSERT INTO apex_auth.mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [claims.sub, sha256(normRecovery(rc))]);
        }
        logger.info('mfa enabled', { userId: claims.sub });
      }

      const user = (await client.query(`SELECT ${USER_COLUMNS} FROM auth.users WHERE id = $1`, [claims.sub])).rows[0];
      assertActive(user);
      const next = randomToken(32);
      await client.query(
        `UPDATE apex_auth.sessions SET aal = 'aal2', refresh_token_hash = $2, previous_token_hash = NULL,
                rotated_at = NOW(), last_used_at = NOW(), ip = coalesce($3, ip) WHERE id = $1`,
        [s.id, sha256(next), meta.ip || null]
      );
      const session = await buildResponse(user, s.id, s.auth_method, next, 'aal2');
      const left = (await client.query('SELECT count(*)::int AS n FROM apex_auth.mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [claims.sub])).rows[0].n;
      return { session: { ...session, recovery_codes: recoveryCodes, used_recovery_code: usedRecovery, recovery_codes_left: left } };
    });
    if (outcome.error) throw outcome.error;
    return outcome.session;
  }

  /** Admin CLI: remove two-step verification (lost phone) and end the account's sessions */
  async function resetMfa(email) {
    const normalized = String(email).trim().toLowerCase();
    return db.asService(async (client) => {
      const u = (await client.query('SELECT id FROM auth.users WHERE lower(email) = $1', [normalized])).rows[0];
      if (!u) throw badRequest(`No account with email ${normalized}`);
      await client.query('DELETE FROM apex_auth.mfa_factors WHERE user_id = $1', [u.id]);
      await client.query('DELETE FROM apex_auth.mfa_recovery_codes WHERE user_id = $1', [u.id]);
      await client.query(`UPDATE apex_auth.sessions SET revoked_at = NOW(), revoked_reason = 'mfa_reset' WHERE user_id = $1 AND revoked_at IS NULL`, [u.id]);
      return { id: u.id };
    });
  }

  return { requestOtp, verifyOtp, passwordLogin, refresh, logout, getUser, upsertPasswordUser, mfaStatus, mfaEnroll, mfaVerify, resetMfa };
}
