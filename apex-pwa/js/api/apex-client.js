/**
 * APEX API browser client (ES module, no dependencies).
 *
 * Talks ONLY to the APEX backend (backend/), never to a database vendor, so
 * moving the backend between Supabase, AWS and GCP needs no frontend change.
 * It deliberately exposes the subset of the supabase-js interface the apps
 * already use, so the service layer keeps working unchanged:
 *
 *   const client = createClient('https://api.example.com', { auth: { storageKey: 'apex-auth' } });
 *   await client.from('posts').select('*').eq('sport', 'tennis').order('created_at', { ascending: false }).limit(20);
 *   await client.from('profiles').upsert({...}).select();
 *   await client.rpc('rpc_accept_match_request', { p_request_id });
 *   await client.auth.signInWithOtp({ phone }); await client.auth.verifyOtp({ phone, token });
 *   await client.auth.signInWithPassword({ email, password });
 *   await client.storage.from('avatars').upload(path, blob, { contentType, upsert: true });
 *   client.channel('x').on('postgres_changes', { event: 'INSERT', table: 'messages', filter: 'match_id=eq.<id>' }, cb).subscribe();
 *
 * Every call resolves to { data, error, count? } and never throws for API
 * errors. error = { message, code, details, hint, status }, where code is the
 * Postgres SQLSTATE when the database raised it (P0001, 42501, ...).
 *
 * Canonical copy: apex-pwa/js/api/apex-client.js. The admin console gets a
 * synced copy (apex-admin/sync-shared.js); edit it here only.
 */

const REFRESH_MARGIN_S = 60;

const makeError = (message, code = 'CLIENT_ERROR', status = 0, details = null, hint = null) => ({ message, code, details, hint, status });

function readStore(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}
function writeStore(key, value) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch (e) {
    /* private mode / quota: the session just won't survive a reload */
  }
}

// ====================================================================== HTTP

function createHttp(baseUrl, auth) {
  async function request(path, { method = 'POST', body, headers = {}, raw = false, signal, authRequired = false, retried = false } = {}) {
    const token = await auth._accessToken();
    if (authRequired && !token) return { data: null, error: makeError('Not signed in', 'UNAUTHORIZED', 401) };
    let res;
    try {
      res = await fetch(baseUrl + path, {
        method,
        headers: {
          ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-Client-Info': 'apex-client/1',
          ...headers
        },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
        signal
      });
    } catch (e) {
      if (e?.name === 'AbortError') return { data: null, error: makeError('Request aborted', 'REQUEST_ABORTED') };
      return { data: null, error: makeError(e?.message || 'Network error', 'NETWORK_ERROR') };
    }
    // Expired between our check and the server's: refresh once and retry
    if (res.status === 401 && token && !retried) {
      const refreshed = await auth._refreshNow();
      if (refreshed) return request(path, { method, body, headers, raw, signal, authRequired, retried: true });
    }
    let json = null;
    if (res.status !== 204) {
      try {
        json = await res.json();
      } catch (e) {
        json = null;
      }
    }
    if (!res.ok) {
      const e = json?.error || {};
      return { data: null, error: makeError(e.message || `HTTP ${res.status}`, e.code || `HTTP_${res.status}`, res.status, e.details || null, e.hint || null) };
    }
    return { data: json, error: null, status: res.status };
  }
  return { request };
}

// ====================================================================== query builder

class QueryBuilder {
  constructor(http, table) {
    this._http = http;
    this._q = { table, action: 'select', select: null, filters: [] };
    this._single = null; // 'single' | 'maybe'
    this._signal = null;
  }

  // ---- actions
  select(columns = '*', { count, head } = {}) {
    // After insert/update/upsert/delete, select() means "return these columns"
    if (this._q.action === 'select') {
      this._q.select = columns;
      if (count) this._q.count = count;
      if (head) this._q.head = true;
    } else {
      this._q.select = columns || '*';
    }
    return this;
  }
  insert(values) {
    Object.assign(this._q, { action: 'insert', values });
    return this;
  }
  upsert(values, { onConflict, ignoreDuplicates } = {}) {
    Object.assign(this._q, { action: 'upsert', values, onConflict, ignoreDuplicates: Boolean(ignoreDuplicates) });
    return this;
  }
  update(values) {
    Object.assign(this._q, { action: 'update', values });
    return this;
  }
  delete() {
    this._q.action = 'delete';
    return this;
  }

  // ---- filters
  _f(column, op, value, not = false) {
    this._q.filters.push(not ? { column, op, value, not: true } : { column, op, value });
    return this;
  }
  eq(c, v) { return this._f(c, 'eq', v); }
  neq(c, v) { return this._f(c, 'neq', v); }
  gt(c, v) { return this._f(c, 'gt', v); }
  gte(c, v) { return this._f(c, 'gte', v); }
  lt(c, v) { return this._f(c, 'lt', v); }
  lte(c, v) { return this._f(c, 'lte', v); }
  like(c, v) { return this._f(c, 'like', v); }
  ilike(c, v) { return this._f(c, 'ilike', v); }
  is(c, v) { return this._f(c, 'is', v); }
  in(c, values) { return this._f(c, 'in', Array.isArray(values) ? values : [values]); }
  contains(c, v) { return this._f(c, 'cs', v); }
  containedBy(c, v) { return this._f(c, 'cd', v); }
  not(c, op, v) { return this._f(c, op, v, true); }
  filter(c, op, v) { return this._f(c, op, v); }
  match(obj) {
    Object.entries(obj || {}).forEach(([c, v]) => this._f(c, 'eq', v));
    return this;
  }
  or(expression) {
    this._q.filters.push({ or: String(expression) });
    return this;
  }

  // ---- modifiers
  order(column, { ascending = true, nullsFirst } = {}) {
    (this._q.order ||= []).push({ column, ascending, ...(nullsFirst !== undefined ? { nullsFirst } : {}) });
    return this;
  }
  limit(n) {
    this._q.limit = n;
    return this;
  }
  range(from, to) {
    this._q.offset = from;
    this._q.limit = to - from + 1;
    return this;
  }
  single() {
    this._single = 'single';
    return this;
  }
  maybeSingle() {
    this._single = 'maybe';
    return this;
  }
  abortSignal(signal) {
    this._signal = signal;
    return this;
  }

  async _execute() {
    const { data: body, error } = await this._http.request('/v1/db/query', { body: this._q, signal: this._signal });
    if (error) return { data: null, error, count: null, status: error.status };
    let data = body?.data ?? null;
    const count = body?.count ?? null;
    if (this._single && Array.isArray(data)) {
      if (data.length === 1) data = data[0];
      else if (data.length === 0 && this._single === 'maybe') data = null;
      else {
        return { data: null, count, status: 406, error: makeError(`JSON object requested, ${data.length} rows returned`, 'PGRST116', 406) };
      }
    }
    return { data, error: null, count, status: 200 };
  }

  then(resolve, reject) {
    return this._execute().then(resolve, reject);
  }
}

// ====================================================================== auth

function createAuth(baseUrl, { storageKey = 'apex-auth', persistSession = true, autoRefreshToken = true } = {}) {
  const listeners = new Set();
  let session = persistSession ? readStore(storageKey) : null;
  let refreshing = null;
  let timer = null;

  const emit = (event) => listeners.forEach((cb) => {
    try {
      cb(event, session);
    } catch (e) {
      console.error('[apex-client] auth listener error', e);
    }
  });

  function setSession(next, event) {
    session = next;
    if (persistSession) writeStore(storageKey, next);
    schedule();
    if (event) emit(event);
  }

  function schedule() {
    clearTimeout(timer);
    if (!autoRefreshToken || !session?.expires_at) return;
    const ms = Math.max(5000, (session.expires_at - REFRESH_MARGIN_S) * 1000 - Date.now());
    timer = setTimeout(() => refreshNow().catch(() => {}), Math.min(ms, 2 ** 31 - 1));
  }

  async function post(path, body, accessToken) {
    try {
      const headers = { 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) };
      const res = await fetch(baseUrl + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const json = res.status === 204 ? null : await res.json().catch(() => null);
      if (!res.ok) return { data: null, error: makeError(json?.error?.message || `HTTP ${res.status}`, json?.error?.code || `HTTP_${res.status}`, res.status) };
      return { data: json, error: null };
    } catch (e) {
      return { data: null, error: makeError(e?.message || 'Network error', 'NETWORK_ERROR') };
    }
  }

  /** One refresh at a time, across tabs too (Web Locks); reuse another tab's fresh result */
  async function refreshNow() {
    if (refreshing) return refreshing;
    const run = async () => {
      const stored = persistSession ? readStore(storageKey) : session;
      if (stored?.refresh_token && session?.refresh_token && stored.refresh_token !== session.refresh_token) {
        session = stored; // another tab already rotated it
        schedule();
        if (stored.expires_at - Date.now() / 1000 > REFRESH_MARGIN_S) return session;
      }
      const token = (stored || session)?.refresh_token;
      if (!token) return null;
      const { data, error } = await post('/v1/auth/token', { grant_type: 'refresh_token', refresh_token: token });
      if (error) {
        if (error.status === 401 || error.status === 403) setSession(null, 'SIGNED_OUT');
        return null; // network errors: keep the session and try again later
      }
      setSession(data, 'TOKEN_REFRESHED');
      return session;
    };
    refreshing = (typeof navigator !== 'undefined' && navigator.locks?.request
      ? navigator.locks.request(`${storageKey}:refresh`, run)
      : run()
    ).finally(() => (refreshing = null));
    return refreshing;
  }

  async function currentSession() {
    if (!session) return null;
    if (session.expires_at - Date.now() / 1000 <= REFRESH_MARGIN_S) await refreshNow();
    return session;
  }

  // Keep tabs in sync: sign-in / refresh / sign-out in one tab applies to all
  if (persistSession && typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
      if (e.key !== storageKey) return;
      const next = readStore(storageKey);
      const was = session;
      session = next;
      schedule();
      if (!next && was) emit('SIGNED_OUT');
      else if (next && !was) emit('SIGNED_IN');
      else if (next) emit('TOKEN_REFRESHED');
    });
  }
  schedule();

  const api = {
    async signInWithOtp({ phone }) {
      const { data, error } = await post('/v1/auth/otp', { phone });
      // code is present only when the API runs SMS_PROVIDER=onscreen (no SMS sent)
      return { data: error ? null : { user: null, session: null, code: data?.code || null }, error };
    },
    async verifyOtp({ phone, token }) {
      const { data, error } = await post('/v1/auth/verify', { phone, token });
      if (error) return { data: { user: null, session: null }, error };
      setSession(data, 'SIGNED_IN');
      return { data: { user: data.user, session: data }, error: null };
    },
    async signInWithPassword({ email, password }) {
      const { data, error } = await post('/v1/auth/token', { grant_type: 'password', email, password });
      if (error) return { data: { user: null, session: null }, error };
      setSession(data, 'SIGNED_IN');
      return { data: { user: data.user, session: data }, error: null };
    },
    async getSession() {
      return { data: { session: await currentSession() }, error: null };
    },
    async getUser() {
      const s = await currentSession();
      if (!s) return { data: { user: null }, error: makeError('Not signed in', 'UNAUTHORIZED', 401) };
      try {
        const res = await fetch(baseUrl + '/v1/auth/user', { headers: { Authorization: `Bearer ${s.access_token}` } });
        const json = await res.json().catch(() => null);
        if (!res.ok) {
          if (res.status === 401) setSession(null, 'SIGNED_OUT');
          return { data: { user: null }, error: makeError(json?.error?.message || 'Not signed in', json?.error?.code || 'UNAUTHORIZED', res.status) };
        }
        return { data: { user: json }, error: null };
      } catch (e) {
        // Offline: trust the locally stored user so the app keeps working
        return { data: { user: s.user || null }, error: null };
      }
    },
    async refreshSession() {
      const s = await refreshNow();
      return s ? { data: { session: s, user: s.user }, error: null } : { data: { session: null, user: null }, error: makeError('Could not refresh session', 'REFRESH_FAILED', 401) };
    },
    async signOut() {
      const s = session;
      setSession(null, 'SIGNED_OUT');
      if (s) {
        try {
          await fetch(baseUrl + '/v1/auth/logout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.access_token}` },
            body: JSON.stringify({ refresh_token: s.refresh_token })
          });
        } catch (e) {
          /* already signed out locally */
        }
      }
      return { error: null };
    },
    /**
     * Two-step verification (required for admin accounts). Like supabase-js auth.mfa,
     * but one authenticator app per account:
     *   status() → { enrolled, aal, required, recovery_codes_left }
     *   enroll() → { secret, otpauth_url, qr_code }      (first-time setup)
     *   verify({ code }) → upgrades this session to aal2; { recovery_codes } on first setup
     */
    mfa: {
      async status() {
        const s = await currentSession();
        if (!s) return { data: null, error: makeError('Not signed in', 'UNAUTHORIZED', 401) };
        return post('/v1/auth/mfa', undefined, s.access_token);
      },
      async enroll() {
        const s = await currentSession();
        if (!s) return { data: null, error: makeError('Not signed in', 'UNAUTHORIZED', 401) };
        return post('/v1/auth/mfa/enroll', {}, s.access_token);
      },
      async verify({ code }) {
        const s = await currentSession();
        if (!s) return { data: null, error: makeError('Not signed in', 'UNAUTHORIZED', 401) };
        const { data, error } = await post('/v1/auth/mfa/verify', { code }, s.access_token);
        if (error) return { data: null, error };
        const { recovery_codes, used_recovery_code, recovery_codes_left, ...next } = data;
        setSession(next, 'MFA_CHALLENGE_VERIFIED');
        return { data: { session: next, recovery_codes: recovery_codes || null, used_recovery_code, recovery_codes_left }, error: null };
      }
    },
    onAuthStateChange(cb) {
      listeners.add(cb);
      setTimeout(() => cb('INITIAL_SESSION', session), 0);
      return { data: { subscription: { unsubscribe: () => listeners.delete(cb) } } };
    },
    // internal
    _accessToken: async () => (await currentSession())?.access_token || null,
    _refreshNow: async () => Boolean(await refreshNow()),
    _onChange: (cb) => listeners.add(cb)
  };
  return api;
}

// ====================================================================== storage

function createStorageApi(baseUrl, http) {
  const enc = (p) => String(p).split('/').map(encodeURIComponent).join('/');
  return {
    from(bucket) {
      return {
        async upload(path, file, { contentType, upsert = false } = {}) {
          const { data, error } = await http.request(`/v1/storage/object/${encodeURIComponent(bucket)}/${enc(path)}`, {
            method: 'PUT',
            body: file,
            raw: true,
            authRequired: true,
            headers: { 'Content-Type': contentType || file?.type || 'application/octet-stream', 'x-upsert': String(Boolean(upsert)) }
          });
          return { data: error ? null : { path: data.path, fullPath: data.Key, publicUrl: data.publicUrl }, error };
        },
        /** Short-lived link to a private file you may read (same shape as supabase-js) */
        async createSignedUrl(path, expiresIn = 300) {
          const { data, error } = await http.request(`/v1/storage/object/sign/${encodeURIComponent(bucket)}/${enc(path)}`, {
            method: 'POST',
            body: { expiresIn },
            authRequired: true
          });
          return { data: error ? null : { signedUrl: data.signedUrl }, error };
        },
        getPublicUrl(path) {
          return { data: { publicUrl: `${baseUrl}/v1/storage/public/${encodeURIComponent(bucket)}/${enc(path)}` } };
        },
        async remove(paths) {
          for (const p of [].concat(paths)) {
            const { error } = await http.request(`/v1/storage/object/${encodeURIComponent(bucket)}/${enc(p)}`, { method: 'DELETE', authRequired: true });
            if (error) return { data: null, error };
          }
          return { data: [].concat(paths), error: null };
        }
      };
    }
  };
}

// ====================================================================== realtime

function matchesFilter(filter, row) {
  if (!filter) return true;
  const m = /^([A-Za-z_][A-Za-z0-9_]*)=(eq|neq|lt|lte|gt|gte|in)\.(.*)$/.exec(filter);
  if (!m || !row) return false;
  const [, col, op, raw] = m;
  const v = row[col];
  const s = v === null || v === undefined ? 'null' : String(v);
  switch (op) {
    case 'eq': return s === raw;
    case 'neq': return s !== raw;
    case 'in': return raw.replace(/^\(|\)$/g, '').split(',').map((x) => x.trim()).includes(s);
    case 'lt': return v < raw;
    case 'lte': return v <= raw;
    case 'gt': return v > raw;
    case 'gte': return v >= raw;
    default: return false;
  }
}

function createRealtime(baseUrl, auth) {
  const channels = new Set();
  let controller = null;
  let retry = 0;
  let retryTimer = null;

  const broadcastStatus = (status) => channels.forEach((ch) => ch._status(status));

  async function open() {
    if (controller || !channels.size) return;
    const my = (controller = new AbortController());
    try {
      const token = await auth._accessToken();
      const res = await fetch(baseUrl + '/v1/realtime', { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: my.signal });
      if (!res.ok || !res.body) throw new Error(`realtime HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event === 'ready') {
            retry = 0;
            broadcastStatus('SUBSCRIBED');
          } else if (event === 'change' && data) {
            let payload;
            try {
              payload = JSON.parse(data);
            } catch (e) {
              continue;
            }
            channels.forEach((ch) => ch._dispatch(payload));
          } else if (event === 'resync') {
            broadcastStatus('CHANNEL_ERROR'); // events may be missing: let listeners re-fetch
          }
        }
      }
      throw new Error('realtime stream ended');
    } catch (e) {
      if (my.signal.aborted) return; // closed on purpose
      if (controller === my) controller = null;
      if (!channels.size) return;
      broadcastStatus('CHANNEL_ERROR');
      clearTimeout(retryTimer);
      retryTimer = setTimeout(open, Math.min(30000, 1000 * 2 ** retry++));
    }
  }

  function close() {
    clearTimeout(retryTimer);
    if (controller) controller.abort();
    controller = null;
  }

  // New identity → new stream (the server routes events by user)
  auth._onChange((event) => {
    if (['SIGNED_IN', 'SIGNED_OUT', 'TOKEN_REFRESHED'].includes(event) && channels.size) {
      close();
      open();
    }
  });
  if (typeof window !== 'undefined') window.addEventListener('online', () => channels.size && !controller && open());

  function channel(name) {
    const bindings = [];
    let statusCb = null;
    const ch = {
      name,
      on(type, opts, cb) {
        if (type === 'postgres_changes') bindings.push({ event: opts?.event || '*', table: opts?.table, filter: opts?.filter || '', cb });
        return ch;
      },
      subscribe(cb) {
        statusCb = cb || null;
        channels.add(ch);
        if (controller) setTimeout(() => statusCb?.('SUBSCRIBED'), 0);
        else open();
        return ch;
      },
      unsubscribe() {
        channels.delete(ch);
        statusCb = null;
        if (!channels.size) close();
        return Promise.resolve('ok');
      },
      _status(s) {
        try {
          statusCb?.(s);
        } catch (e) {}
      },
      _dispatch(p) {
        for (const b of bindings) {
          if (b.table && b.table !== p.table) continue;
          if (b.event !== '*' && b.event !== p.eventType) continue;
          if (!matchesFilter(b.filter, p.eventType === 'DELETE' ? p.old : p.new)) continue;
          try {
            b.cb(p);
          } catch (e) {
            console.error('[apex-client] realtime handler error', e);
          }
        }
      }
    };
    return ch;
  }

  return { channel, removeChannel: (ch) => ch.unsubscribe(), removeAllChannels: () => [...channels].forEach((ch) => ch.unsubscribe()) };
}

// ====================================================================== public

export function createClient(apiUrl, options = {}) {
  if (!apiUrl) throw new Error('createClient: apiUrl is required');
  const baseUrl = String(apiUrl).replace(/\/+$/, '');
  const auth = createAuth(baseUrl, options.auth || {});
  const http = createHttp(baseUrl, auth);
  const realtime = createRealtime(baseUrl, auth);
  return {
    from: (table) => new QueryBuilder(http, table),
    rpc: async (fn, args = {}, { signal } = {}) => {
      const { data, error } = await http.request(`/v1/rpc/${encodeURIComponent(fn)}`, { body: args || {}, signal });
      return { data: error ? null : data?.data ?? null, error };
    },
    auth,
    /**
     * Call a non-table API endpoint (e.g. /v1/account/delete, /v1/payments/checkout)
     * with the current session. Returns { data, error } like everything else.
     */
    request: (path, { method = 'POST', body, signal } = {}) =>
      http.request(path.startsWith('/') ? path : `/${path}`, { method, body, signal, authRequired: true }),
    storage: createStorageApi(baseUrl, http),
    channel: realtime.channel,
    removeChannel: realtime.removeChannel,
    removeAllChannels: realtime.removeAllChannels
  };
}
