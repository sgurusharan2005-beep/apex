/**
 * Small crypto helpers + phone normalisation. Node's crypto only.
 */
import crypto from 'node:crypto';

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
export const hmac = (secret, value) => crypto.createHmac('sha256', secret).update(String(value)).digest('hex');

/** Constant-time comparison of two hex/base64 strings */
export function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) {
    crypto.timingSafeEqual(ba, ba); // keep timing uniform
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

/** Uniformly random numeric code (no modulo bias) */
export function numericCode(length) {
  let out = '';
  while (out.length < length) out += crypto.randomInt(0, 10).toString();
  return out;
}

/**
 * Normalise a phone number to E.164 digits WITHOUT the leading "+",
 * the same format Supabase stores in auth.users.phone, so migrated users match.
 *   "98765 43210" → "919876543210"   (default country code 91)
 *   "+1 415 555 0100" → "14155550100"
 * Returns null when the input can't be a phone number.
 */
export function normalizePhone(raw, defaultCountryCode = '91') {
  if (raw == null) return null;
  const s = String(raw).trim();
  const hasPlus = s.startsWith('+');
  let digits = s.replace(/\D/g, '');
  if (!digits) return null;
  if (!hasPlus) {
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (digits.length === 10) digits = defaultCountryCode + digits;
  }
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

export const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
