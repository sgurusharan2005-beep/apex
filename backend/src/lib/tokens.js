/**
 * Access tokens: short-lived HS256 JWTs.
 *
 * Claims follow the Supabase / PostgREST convention (sub, role, aud, aal,
 * amr, session_id, phone, email) because the database reads them through
 * auth.uid() / auth.jwt(). The same claims are written into
 * `request.jwt.claims` for every query.
 *
 * Key rotation: set JWT_SECRET to the new key and JWT_SECRET_PREVIOUS to the
 * old one for one access-token lifetime, then drop the previous key.
 */
import { SignJWT, jwtVerify, errors as joseErrors } from 'jose';
import { unauthorized } from './errors.js';

export function createTokenService(jwtConfig) {
  const enc = new TextEncoder();
  const current = enc.encode(jwtConfig.secret);
  const previous = jwtConfig.previousSecret ? enc.encode(jwtConfig.previousSecret) : null;

  async function sign({ user, sessionId, method, aal = 'aal1' }) {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + jwtConfig.accessTtl;
    const token = await new SignJWT({
      role: 'authenticated',
      aal,
      amr: [{ method, timestamp: now }],
      session_id: sessionId,
      phone: user.phone || '',
      email: user.email || ''
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(user.id)
      .setAudience('authenticated')
      .setIssuer(jwtConfig.issuer)
      .setIssuedAt(now)
      .setExpirationTime(exp)
      .sign(current);
    return { token, expiresAt: exp, expiresIn: jwtConfig.accessTtl };
  }

  /** Returns the claims or throws 401 */
  async function verify(token) {
    const opts = { issuer: jwtConfig.issuer, audience: 'authenticated', algorithms: ['HS256'] };
    try {
      return (await jwtVerify(token, current, opts)).payload;
    } catch (e) {
      if (previous && e instanceof joseErrors.JWSSignatureVerificationFailed) {
        try {
          return (await jwtVerify(token, previous, opts)).payload;
        } catch (e2) {
          /* fall through */
        }
      }
      if (e instanceof joseErrors.JWTExpired) throw unauthorized('Session expired', 'TOKEN_EXPIRED');
      throw unauthorized('Invalid session token', 'TOKEN_INVALID');
    }
  }

  /**
   * Short-lived capability for ONE private storage object (a signed URL).
   * Its own audience, so it can never be used as a session token.
   */
  async function signObjectUrl(key, ttlSeconds) {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ key })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setAudience('storage')
      .setIssuer(jwtConfig.issuer)
      .setIssuedAt(now)
      .setExpirationTime(now + ttlSeconds)
      .sign(current);
  }

  /** Returns the object key the token grants, or null if invalid/expired */
  async function verifyObjectUrl(token) {
    const opts = { issuer: jwtConfig.issuer, audience: 'storage', algorithms: ['HS256'] };
    for (const secret of [current, previous].filter(Boolean)) {
      try {
        const { payload } = await jwtVerify(String(token || ''), secret, opts);
        return typeof payload.key === 'string' ? payload.key : null;
      } catch (e) {
        /* try the previous key */
      }
    }
    return null;
  }

  return { sign, verify, signObjectUrl, verifyObjectUrl };
}
