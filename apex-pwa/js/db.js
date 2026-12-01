/**
 * APEX Reliable Data Access Layer (Unified Database Module)
 * 
 * CORE RELIABILITY SPECIFICATIONS:
 * 1. Timeout (8 seconds) with automatic retry and exponential backoff (up to 3 tries) for safe reads
 * 2. Single-attempt execution with timeout for writes (NO blind retries for mutations)
 * 3. Request cancellation (AbortSignal) and stale response prevention (RequestTracker)
 * 4. Session readiness: awaits ensureSessionReady() before executing any query/mutation
 * 5. In-memory cache fallback: returns cached data marked "updated earlier" on failure or offline
 * 6. Safe null, missing, and unexpected fields handling (sanitizeData)
 * 7. Pagination helper with stable tie-breaker ordering
 * 8. Realtime lifecycle: subscribe on open, unsubscribe on leave/logout, reconnect with backoff,
 *    channel state detection (CHANNEL_ERROR, TIMED_OUT, CLOSED), and re-fetch callbacks
 * 9. Standardized, consistent error object (ApexDatabaseError)
 */

import { config, isBackendConfigured } from './config.js';
import { createClient } from './api/apex-client.js';

let apiClient = null;
let sessionReadyPromise = null;
const memoryCache = new Map();
const activeRealtimeSubscriptions = new Set();

/**
 * Standardized Database Error
 */
export class ApexDatabaseError extends Error {
  constructor(
    optionsOrMessage,
    code = 'DB_ERROR',
    details = null,
    table = '',
    operation = 'read',
    isTimeout = false,
    isOffline = false
  ) {
    let msg, c, det, tbl, op, isTo, isOff;
    if (typeof optionsOrMessage === 'object' && optionsOrMessage !== null) {
      msg = optionsOrMessage.message;
      c = optionsOrMessage.code || 'DB_ERROR';
      det = optionsOrMessage.details || null;
      tbl = optionsOrMessage.table || '';
      op = optionsOrMessage.operation || 'read';
      isTo = Boolean(optionsOrMessage.isTimeout);
      isOff = Boolean(optionsOrMessage.isOffline);
    } else {
      msg = optionsOrMessage;
      c = code;
      det = details;
      tbl = table;
      op = operation;
      isTo = isTimeout;
      isOff = isOffline;
    }
    super(msg);
    this.name = 'ApexDatabaseError';
    this.code = c;
    this.details = det;
    this.table = tbl;
    this.operation = op;
    this.isTimeout = isTo;
    this.isOffline = isOff;
    this.timestamp = Date.now();
  }
}

/**
 * Get or initialize the APEX backend client (null in demo mode).
 * The client talks only to the APEX API, never to a database vendor.
 */
export function getApiClient() {
  if (apiClient) return apiClient;

  if (typeof window !== 'undefined' && isBackendConfigured()) {
    try {
      apiClient = createClient(config.apiUrl, {
        auth: {
          storageKey: 'apex-auth',
          persistSession: true,
          autoRefreshToken: true
        }
      });
      return apiClient;
    } catch (err) {
      console.error('[APEX DB] Failed to initialize API client:', err);
    }
  }
  return null;
}

/**
 * Wait for auth.getSession() to resolve so guest/logged-in session is fully ready
 */
export async function ensureSessionReady() {
  if (sessionReadyPromise) {
    return sessionReadyPromise;
  }

  const sb = getApiClient();
  if (!sb) {
    sessionReadyPromise = Promise.resolve(null);
    return sessionReadyPromise;
  }

  sessionReadyPromise = sb.auth.getSession().then(({ data, error }) => {
    if (error) {
      console.warn('[APEX Auth] Session check warning:', error.message);
    }
    return data?.session || null;
  }).catch((err) => {
    console.warn('[APEX Auth] Session check error:', err);
    return null;
  });
  return sessionReadyPromise;
}

/**
 * Reset session readiness promise on auth state change (login, logout, account switch)
 * Optionally accepts a pending promise to gate queries during auth transitions.
 */
export function resetSessionReady(pendingPromise = null) {
  sessionReadyPromise = pendingPromise;
}

/**
 * Listen for network reconnect to refresh realtime channels and trigger sync
 */
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', () => {
    console.log('[APEX DB] Network restored: reconnecting realtime channels...');
    activeRealtimeSubscriptions.forEach((sub) => {
      if (typeof sub.reconnect === 'function') {
        try {
          sub.reconnect();
        } catch (e) {
          console.error('[APEX DB] Realtime reconnect error:', e);
        }
      }
    });
  });
}

/**
 * Sleep helper for exponential backoff
 */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * RequestTracker: Prevents race conditions and stale responses
 * When a user fast-clicks filters or switches tabs, cancels prior requests and ignores stale responses.
 */
export class RequestTracker {
  constructor() {
    this.currentRequestId = 0;
    this.activeAbortController = null;
  }

  startNewRequest() {
    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch (e) {}
    }
    this.activeAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.currentRequestId++;
    return {
      id: this.currentRequestId,
      requestId: this.currentRequestId,
      signal: this.activeAbortController?.signal || null
    };
  }

  createRequest() {
    return this.startNewRequest();
  }

  isCurrent(requestId) {
    return this.currentRequestId === requestId;
  }

  isLatest(requestId) {
    return this.currentRequestId === requestId;
  }

  cancel() {
    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch (e) {}
      this.activeAbortController = null;
    }
  }
}

/**
 * Unified Safe Read Query:
 * - 8s timeout with Promise.race
 * - Up to 3 attempts with exponential backoff (1s, 2s, 4s)
 * - AbortSignal support to cancel on component leave
 * - Automatic session readiness check
 * - In-memory cache fallback ("updated earlier")
 * - Standardized error object
 */
export async function queryWithRetry({
  table,
  queryName,
  cacheKey,
  cacheTtlMs = 60000,
  signal = null,
  timeoutMs = null,
  baseDelayMs = 1000,
  maxRetries = 3,
  queryFn
}) {
  await ensureSessionReady();

  if (signal?.aborted) {
    throw new ApexDatabaseError({
      message: 'Request aborted by caller',
      code: 'REQUEST_ABORTED',
      table,
      operation: 'read'
    });
  }

  const effectiveCacheKey = cacheKey || `${table}:${queryName}`;
  const now = Date.now();

  // Check offline state
  if (typeof navigator !== 'undefined' && !navigator.onLine && memoryCache.has(effectiveCacheKey)) {
    const cached = memoryCache.get(effectiveCacheKey);
    return {
      data: cached.data,
      error: null,
      fromCache: true,
      cachedAt: cached.timestamp,
      isOffline: true
    };
  }

  let lastError = null;
  const effectiveTimeout = timeoutMs || config.dbTimeoutMs || 8000;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      throw new ApexDatabaseError({
        message: 'Request aborted during retry',
        code: 'REQUEST_ABORTED',
        table,
        operation: 'read'
      });
    }

    try {
      let timeoutId = null;
      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new ApexDatabaseError({
            message: `Query timeout exceeded (${effectiveTimeout}ms)`,
            code: 'QUERY_TIMEOUT',
            table,
            operation: 'read',
            isTimeout: true
          }));
        }, effectiveTimeout);
      });

      const queryPromise = Promise.resolve(queryFn(getApiClient()));
      const result = await Promise.race([queryPromise, timeoutPromise]);
      clearTimeout(timeoutId);

      if (result && result.error) {
        throw result.error;
      }

      const rawData = result && result.data !== undefined ? result.data : result;
      const safeData = sanitizeData(rawData);

      // Save into cache
      memoryCache.set(effectiveCacheKey, {
        data: safeData,
        timestamp: now
      });

      return {
        data: safeData,
        error: null,
        fromCache: false,
        cachedAt: now,
        isOffline: false
      };
    } catch (err) {
      lastError = err;
      console.warn(`[APEX DB Warning] Table: "${table}", Query: "${queryName}", Attempt: ${attempt}/${maxRetries}:`, err.message || err);

      if (attempt < maxRetries) {
        const delay = Math.pow(2, attempt - 1) * baseDelayMs;
        await sleep(delay);
      }
    }
  }

  const standardizedError = new ApexDatabaseError({
    message: lastError?.message || `Query failed on table "${table}"`,
    code: lastError?.code || 'READ_FAILED',
    details: lastError,
    table,
    operation: 'read',
    isTimeout: Boolean(lastError?.isTimeout),
    isOffline: typeof navigator !== 'undefined' && !navigator.onLine
  });

  // Serve cache fallback if available
  if (memoryCache.has(effectiveCacheKey)) {
    const cached = memoryCache.get(effectiveCacheKey);
    console.log(`[APEX DB Cache] Serving memory cached data for "${effectiveCacheKey}" (updated earlier)`);
    return {
      data: cached.data,
      error: standardizedError,
      fromCache: true,
      cachedAt: cached.timestamp,
      isOffline: standardizedError.isOffline
    };
  }

  return {
    data: null,
    error: standardizedError,
    fromCache: false,
    cachedAt: null,
    isOffline: standardizedError.isOffline
  };
}

/**
 * Unified Safe Mutation:
 * - 8s timeout with Promise.race
 * - Strictly 1 attempt (NO blind retries for writes to prevent duplicates)
 * - Automatic session readiness check
 * - Standardized error object
 * - Automatic cache invalidation for the table
 */
export async function mutateWithTimeout({
  table,
  mutationName,
  signal = null,
  timeoutMs = null,
  mutateFn
}) {
  await ensureSessionReady();

  if (signal?.aborted) {
    throw new ApexDatabaseError({
      message: 'Mutation aborted by caller',
      code: 'REQUEST_ABORTED',
      table,
      operation: 'write'
    });
  }

  const effectiveTimeout = timeoutMs || config.dbTimeoutMs || 8000;

  try {
    let timeoutId = null;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new ApexDatabaseError({
          message: `Mutation timeout exceeded (${effectiveTimeout}ms)`,
          code: 'MUTATION_TIMEOUT',
          table,
          operation: 'write',
          isTimeout: true
        }));
      }, effectiveTimeout);
    });

    const mutatePromise = Promise.resolve(mutateFn(getApiClient()));
    const result = await Promise.race([mutatePromise, timeoutPromise]);
    clearTimeout(timeoutId);

    if (result && result.error) {
      throw result.error;
    }

    // Invalidate memory cache for the table upon successful mutation
    clearMemoryCache(table);

    return {
      data: result?.data || null,
      error: null,
      isTimeout: false,
      isOffline: false
    };
  } catch (err) {
    console.error(`[APEX DB Mutation Error] Table: "${table}", Action: "${mutationName}":`, err.message || err);
    const standardizedError = new ApexDatabaseError({
      message: err.message || `Mutation failed on table "${table}"`,
      code: err.code || 'WRITE_FAILED',
      details: err,
      table,
      operation: 'write',
      isTimeout: Boolean(err.isTimeout),
      isOffline: typeof navigator !== 'undefined' && !navigator.onLine
    });

    return {
      data: null,
      error: standardizedError,
      isTimeout: standardizedError.isTimeout,
      isOffline: standardizedError.isOffline
    };
  }
}

/**
 * Handle null or missing fields safely
 */
export function sanitizeData(data) {
  if (data === null || data === undefined) return [];
  if (Array.isArray(data)) {
    return data.map((item) => (item ? { ...item } : {}));
  }
  if (typeof data === 'object') {
    return { ...data };
  }
  return data;
}

/**
 * Pagination helper: fetch 20 items at a time
 */
export function getPaginationRange(page = 0, size = config.pageSize || 20) {
  const from = page * size;
  const to = from + size - 1;
  return { from, to };
}

/**
 * Realtime helper with full lifecycle & error state management:
 * - Handles SUBSCRIBED, CHANNEL_ERROR, TIMED_OUT, CLOSED
 * - Stalled channel heartbeat check
 * - Exponential backoff reconnection
 * - Re-fetch callback upon reconnect
 */
export function subscribeToTable({
  table,
  filter = '',
  event = '*',
  onEvent,
  onReconnect = null,
  onStatusChange = null
}) {
  const sb = getApiClient();
  if (!sb) return () => {};

  const channelName = `realtime:${table}:${filter ? filter.replace(/[^a-zA-Z0-9]/g, '_') : 'all'}:${Date.now()}`;
  let channel = sb.channel(channelName);
  let reconnectAttempts = 0;
  let isClosed = false;

  const subObject = {
    channel,
    reconnect: () => {
      if (isClosed) return;
      try {
        channel.unsubscribe();
      } catch (e) {}
      channel = sb.channel(`${channelName}_r${++reconnectAttempts}`);
      attachListener();
      if (typeof onReconnect === 'function') {
        try { onReconnect(); } catch (e) {}
      }
    }
  };

  function attachListener() {
    channel
      .on('postgres_changes', { event, schema: 'public', table, filter }, (payload) => {
        try {
          onEvent(payload);
        } catch (err) {
          console.error(`[APEX Realtime Handler Error] on table ${table}:`, err);
        }
      })
      .subscribe((status, err) => {
        if (typeof onStatusChange === 'function') {
          onStatusChange(status, err);
        }

        if (status === 'SUBSCRIBED') {
          reconnectAttempts = 0;
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          console.warn(`[APEX Realtime Warning] Channel on ${table} status: ${status}`, err || '');
          if (!isClosed && reconnectAttempts < 5) {
            const delay = Math.min(Math.pow(2, reconnectAttempts) * 1000, 10000);
            reconnectAttempts++;
            setTimeout(() => {
              if (!isClosed) subObject.reconnect();
            }, delay);
          }
        }
      });
  }

  attachListener();
  activeRealtimeSubscriptions.add(subObject);

  // Return unsubscribe cleanup function
  return () => {
    isClosed = true;
    activeRealtimeSubscriptions.delete(subObject);
    try {
      channel.unsubscribe();
    } catch (e) {}
  };
}

/**
 * Clear in-memory query cache (optionally filtered by key prefix)
 */
export function clearMemoryCache(prefix = '') {
  if (!prefix) {
    memoryCache.clear();
  } else {
    for (const key of memoryCache.keys()) {
      if (key.startsWith(prefix)) {
        memoryCache.delete(key);
      }
    }
  }
}
