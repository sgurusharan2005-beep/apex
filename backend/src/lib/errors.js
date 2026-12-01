/**
 * One error shape for the whole API:
 *   HTTP <status>  { "error": { "message", "code", "details", "hint" } }
 *
 * `code` is the Postgres SQLSTATE when the database raised it (e.g. P0001 for
 * RAISE EXCEPTION, 42501 for an RLS denial), which is what the frontends
 * already branch on. Non-database errors use stable upper-case codes.
 */
export class ApiError extends Error {
  constructor(status, message, code = 'API_ERROR', details = null, hint = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.hint = hint;
    this.expose = true;
  }
}

export const badRequest = (msg, code = 'BAD_REQUEST', details) => new ApiError(400, msg, code, details);
export const unauthorized = (msg = 'Not signed in', code = 'UNAUTHORIZED') => new ApiError(401, msg, code);
export const forbidden = (msg = 'Forbidden', code = 'FORBIDDEN') => new ApiError(403, msg, code);
export const notFound = (msg = 'Not found', code = 'NOT_FOUND') => new ApiError(404, msg, code);
export const tooMany = (msg = 'Too many requests, slow down.', code = 'RATE_LIMITED') => new ApiError(429, msg, code);

/** SQLSTATE → HTTP status (mirrors PostgREST so client behaviour is unchanged) */
function statusForSqlState(code) {
  if (!code) return 500;
  if (code === '42501') return 403; // insufficient_privilege / RLS
  if (code === 'P0001') return 400; // RAISE EXCEPTION (business rule)
  if (code === 'P0002') return 404; // no_data_found
  if (code === '23505' || code === '23503' || code === '40001' || code === '40P01') return 409;
  if (code === '57014') return 504; // statement timeout
  if (code.startsWith('22') || code.startsWith('23')) return 400; // data / constraint
  if (code === '42883' || code === '42P01' || code === '42703') return 400; // undefined fn/table/column
  if (code.startsWith('08') || code === '53300' || code === '57P01') return 503; // connection / too many conns / shutdown
  return 500;
}

/** Convert anything thrown into { status, body } without leaking internals */
export function toHttpError(err) {
  if (err instanceof ApiError) {
    return { status: err.status, body: { error: { message: err.message, code: err.code, details: err.details, hint: err.hint } } };
  }
  // node-postgres DatabaseError: has a 5-char SQLSTATE `code`
  if (err && typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code) && 'severity' in err) {
    const status = statusForSqlState(err.code);
    if (status >= 500 && status !== 503 && status !== 504) {
      return { status, body: { error: { message: 'Database error', code: err.code, details: null, hint: null } } };
    }
    const message = err.code === '57014' ? 'The database took too long to respond' : err.message;
    return { status, body: { error: { message, code: err.code, details: err.detail || null, hint: err.hint || null } } };
  }
  if (err?.type === 'entity.too.large') {
    return { status: 413, body: { error: { message: 'Request body too large', code: 'PAYLOAD_TOO_LARGE' } } };
  }
  if (err?.type === 'entity.parse.failed') {
    return { status: 400, body: { error: { message: 'Malformed JSON body', code: 'BAD_JSON' } } };
  }
  return { status: 500, body: { error: { message: 'Internal server error', code: 'INTERNAL' } } };
}
