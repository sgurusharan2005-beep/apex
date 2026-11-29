/**
 * APEX Reliable Data Access Layer
 * 
 * GLOBAL RELIABILITY RULES:
 * 1. Timeout (8 seconds) with automatic retry and exponential backoff (up to 3 tries)
 * 2. Session readiness: waits for auth.getSession() before queries
 * 3. In-memory cache: returns previous successful data marked "updated earlier" on failure or offline
 * 4. Safe null/missing fields handling
 * 5. Pagination helper (20 at a time)
 * 6. Realtime subscription & reconnection on network drop
 * 7. Structured error logging with table name and query
 * 8. Only anon key used with Row Level Security
 */

import { config, isSupabaseConfigured } from './config.js';

let supabaseClient = null;
let sessionReadyPromise = null;
const memoryCache = new Map();
const activeRealtimeSubscriptions = new Set();

/**
 * Get or initialize the Supabase client
 */
export function getSupabase() {
  if (supabaseClient) return supabaseClient;

  if (window.supabase && isSupabaseConfigured()) {
    try {
      supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true
        }
      });
      return supabaseClient;
    } catch (err) {
      console.error('[APEX DB] Failed to initialize Supabase client:', err);
    }
  }
  return null;
}

/**
 * Wait for auth.getSession() to resolve so guest/logged-in session is ready
 */
export async function ensureSessionReady() {
  const sb = getSupabase();
  if (!sb) return null;

  if (!sessionReadyPromise) {
    sessionReadyPromise = sb.auth.getSession().then(({ data, error }) => {
      if (error) {
        console.warn('[APEX Auth] Session check warning:', error.message);
      }
      return data?.session || null;
    }).catch((err) => {
      console.warn('[APEX Auth] Session check error:', err);
      return null;
    });
  }
  return sessionReadyPromise;
}

/**
 * Listen for network reconnect to refresh realtime channels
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
 * Execute a database query with:
 * - 8s timeout
 * - Up to 3 retries with backoff
 * - In-memory cache fallback ("updated earlier")
 * - Session readiness check
 * - Safe error logging
 */
export async function queryWithRetry({
  table,
  queryName,
  cacheKey,
  cacheTtlMs = 60000,
  queryFn
}) {
  await ensureSessionReady();

  const effectiveCacheKey = cacheKey || `${table}:${queryName}`;
  const now = Date.now();

  // Network check
  if (!navigator.onLine && memoryCache.has(effectiveCacheKey)) {
    const cached = memoryCache.get(effectiveCacheKey);
    return {
      data: cached.data,
      error: null,
      fromCache: true,
      cachedAt: cached.timestamp,
      isOffline: true
    };
  }

  const maxTries = 3;
  let lastError = null;

  for (let attempt = 1; attempt <= maxTries; attempt++) {
    try {
      // 8-second timeout promise race
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`Query timeout (exceeded ${config.dbTimeoutMs}ms)`)), config.dbTimeoutMs);
      });

      const result = await Promise.race([queryFn(getSupabase()), timeoutPromise]);

      if (result && result.error) {
        throw result.error;
      }

      const safeData = sanitizeData(result?.data);

      // Save into in-memory cache
      memoryCache.set(effectiveCacheKey, {
        data: safeData,
        timestamp: now
      });

      return {
        data: safeData,
        error: null,
        fromCache: false,
        cachedAt: now
      };
    } catch (err) {
      lastError = err;
      console.warn(`[APEX DB Warning] Table: "${table}", Query: "${queryName}", Attempt: ${attempt}/${maxTries}:`, err.message || err);

      if (attempt < maxTries) {
        // Backoff: 1000ms, 2000ms, 4000ms
        const delay = Math.pow(2, attempt - 1) * 1000;
        await sleep(delay);
      }
    }
  }

  // Log final failure with table and query details
  console.error(`[APEX DB Error] Table "${table}" query "${queryName}" failed after ${maxTries} attempts:`, lastError);

  // Fallback to in-memory cache if available
  if (memoryCache.has(effectiveCacheKey)) {
    const cached = memoryCache.get(effectiveCacheKey);
    console.log(`[APEX DB Cache] Serving memory cached data for "${effectiveCacheKey}" (updated earlier)`);
    return {
      data: cached.data,
      error: lastError,
      fromCache: true,
      cachedAt: cached.timestamp
    };
  }

  return {
    data: null,
    error: lastError,
    fromCache: false,
    cachedAt: null
  };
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
export function getPaginationRange(page = 0, size = config.pageSize) {
  const from = page * size;
  const to = from + size - 1;
  return { from, to };
}

/**
 * Realtime helper with safe unsubscription
 */
export function subscribeToTable({
  table,
  filter = '',
  event = '*',
  onEvent
}) {
  const sb = getSupabase();
  if (!sb) return () => {};

  const channelName = `realtime:${table}:${Date.now()}`;
  let channel = sb.channel(channelName);

  const subObject = {
    channel,
    reconnect: () => {
      channel.unsubscribe();
      channel = sb.channel(channelName);
      attachListener();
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
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          // Channel active
        }
      });
  }

  attachListener();
  activeRealtimeSubscriptions.add(subObject);

  // Return unsubscribe cleanup function
  return () => {
    activeRealtimeSubscriptions.delete(subObject);
    try {
      channel.unsubscribe();
    } catch (e) {
      // ignore unsubscribe errors
    }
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
