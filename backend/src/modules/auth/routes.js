/**
 * /v1/auth
 *   POST /otp            { phone }                       → 200 { ok }          (sends SMS)
 *   POST /verify         { phone, token }                → session
 *   POST /token          { grant_type: 'password', email, password }      → session
 *                        { grant_type: 'refresh_token', refresh_token }   → session (rotated)
 *   GET  /user                                           → user            (Bearer)
 *   POST /logout         { refresh_token? }              → 204             (revokes the session)
 *
 * Two-step verification (required for admins, see migration 021), all Bearer:
 *   GET  /mfa                                            → { enrolled, aal, required, recovery_codes_left }
 *   POST /mfa/enroll                                     → { secret, otpauth_url, qr_code }   (setup; refused once active)
 *   POST /mfa/verify     { code }                        → session at aal2 (+ recovery_codes on first setup)
 *
 * session = { access_token, token_type, expires_in, expires_at, refresh_token, user }
 */
import express from 'express';
import { wrap, limiter, requireUser } from '../../middleware/index.js';
import { badRequest } from '../../lib/errors.js';
import { sha256 } from '../../lib/security.js';

export function authRoutes({ auth, db, config }) {
  const r = express.Router();
  const meta = (req) => ({ ip: req.ip, userAgent: req.get('user-agent') || '' });
  r.use(limiter({ windowSeconds: config.limits.windowSeconds, max: config.limits.authMax, keyPrefix: 'auth:' }));

  r.post('/otp', wrap(async (req, res) => {
    const sent = await auth.requestOtp(req.body?.phone, meta(req));
    res.json(sent.code ? { ok: true, code: sent.code } : { ok: true });
  }));

  r.post('/verify', wrap(async (req, res) => {
    res.json(await auth.verifyOtp(req.body?.phone, req.body?.token, meta(req)));
  }));

  r.post('/token', wrap(async (req, res) => {
    const grant = req.body?.grant_type || req.query.grant_type;
    if (grant === 'password') return res.json(await auth.passwordLogin(req.body?.email, req.body?.password, meta(req)));
    if (grant === 'refresh_token') return res.json(await auth.refresh(req.body?.refresh_token, meta(req)));
    throw badRequest('grant_type must be password or refresh_token', 'UNSUPPORTED_GRANT');
  }));

  r.get('/mfa', requireUser, wrap(async (req, res) => {
    res.json(await auth.mfaStatus(req.claims));
  }));

  r.post('/mfa/enroll', requireUser, wrap(async (req, res) => {
    res.json(await auth.mfaEnroll(req.claims));
  }));

  r.post('/mfa/verify', requireUser, wrap(async (req, res) => {
    res.json(await auth.mfaVerify(req.claims, req.body?.code, meta(req)));
  }));

  r.get('/user', requireUser, wrap(async (req, res) => {
    res.json(await auth.getUser(req.claims.sub));
  }));

  // Works with an expired access token too (via the refresh token), so "sign out" always ends the session.
  r.post('/logout', wrap(async (req, res) => {
    let sessionId = req.claims?.session_id;
    if (!sessionId && typeof req.body?.refresh_token === 'string') {
      const { rows } = await db.query('SELECT id FROM apex_auth.sessions WHERE refresh_token_hash = $1', [sha256(req.body.refresh_token)]);
      sessionId = rows[0]?.id;
    }
    await auth.logout(sessionId);
    res.status(204).end();
  }));

  return r;
}
