/**
 * APEX Posts Service
 * 
 * Global Reliability Rules implemented:
 * - 8-second timeout on all database calls
 * - Automatic retry with exponential backoff (up to 3 tries)
 * - Session readiness check via ensureSessionReady()
 * - In-memory cache fallback ("updated earlier") on failure or offline
 * - Safe null and missing fields handling
 * - Pagination support (20 per page)
 * - Supabase Realtime subscription with cleanup & reconnect
 * - Strict RLS adherence (only anon key on frontend)
 */

import { queryWithRetry, mutateWithTimeout, subscribeToTable, getPaginationRange, getSupabase } from '../db.js';
import { getCurrentUser, getCurrentProfile, isDemoMode } from '../auth.js';
import { getAllSports } from '../sports.js';
import { localDateStr } from '../components.js';
import { getBlockedUsers } from './safety.js';
import { assertCanPlay, isRuleRejection } from './account.js';

const LOCAL_POSTS_KEY = 'apex_local_posts';

/**
 * Helper to get local stored posts (for test mode / local resilience)
 */
function getLocalPosts() {
  try {
    const raw = localStorage.getItem(LOCAL_POSTS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

/**
 * Helper to save local stored posts
 */
function saveLocalPosts(posts) {
  try {
    localStorage.setItem(LOCAL_POSTS_KEY, JSON.stringify(posts));
  } catch (e) {}
}

/**
 * Keep posts loaded from Supabase in the local cache. Request/cancel flows
 * look posts up there, and posts made on another player's phone would
 * otherwise be missing.
 */
function cacheRemotePosts(posts) {
  if (!Array.isArray(posts) || !posts.length) return;
  const local = getLocalPosts();
  posts.forEach((post) => {
    if (!post?.id) return;
    const i = local.findIndex((x) => x.id === post.id);
    if (i === -1) local.push(post);
    else local[i] = { ...local[i], ...post };
  });
  saveLocalPosts(local);
}

/**
 * Filter out expired posts (scheduled_date < today)
 */
export function isPostExpired(post) {
  if (!post || !post.scheduled_date) return false;
  // Compare YYYY-MM-DD strings in the user's local timezone
  return String(post.scheduled_date).slice(0, 10) < localDateStr();
}

/**
 * Look up a post (local cache) by id
 */
export function getPostById(postId) {
  if (!postId) return null;
  return getLocalPosts().find((p) => p.id === postId) || null;
}

/**
 * Get count of open unexpired posts per sport (for 3x2 grid)
 */
export async function getOpenPostsCountBySport() {
  const sports = getAllSports();
  const counts = {};
  sports.forEach((s) => (counts[s.id] = 0));

  const sb = getSupabase();
  if (sb) {
    const { data } = await queryWithRetry({
      table: 'posts',
      queryName: 'getOpenPostsCount',
      cacheKey: 'posts:open_counts',
      queryFn: async (client) => {
        const todayStr = localDateStr();
        return client
          .from('posts')
          .select('sport')
          .eq('status', 'open')
          .gte('scheduled_date', todayStr);
      }
    });

    if (Array.isArray(data)) {
      data.forEach((p) => {
        if (counts[p.sport] !== undefined) {
          counts[p.sport]++;
        }
      });
      return counts;
    }
  }

  // Local/Test mode fallback
  const local = getLocalPosts();
  local.forEach((p) => {
    if (p.status === 'open' && !isPostExpired(p) && counts[p.sport] !== undefined) {
      counts[p.sport]++;
    }
  });

  return counts;
}

/**
 * Get recent open posts across all sports (for Home horizontal snap scroll row)
 */
export async function getRecentPosts(limit = 10) {
  const sb = getSupabase();
  const todayStr = localDateStr();

  if (sb) {
    const { data, fromCache, cachedAt, error } = await queryWithRetry({
      table: 'posts',
      queryName: 'getRecentPosts',
      cacheKey: `posts:recent:${limit}`,
      queryFn: async (client) => {
        return client
          .from('posts')
          .select(`
            id,
            user_id,
            sport,
            skill_level,
            place,
            scheduled_date,
            time_slot,
            note,
            status,
            created_at,
            poster:public_profiles!posts_user_id_fkey(full_name, photo_url, sports_ratings)
          `)
          .eq('status', 'open')
          .gte('scheduled_date', todayStr)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(limit);
      }
    });

    // An empty list from the server is a real answer ("no open games"); only
    // fall back to this phone's cache when the server could not be reached,
    // otherwise matched/cancelled posts would linger here.
    if (Array.isArray(data)) {
      const sanitized = data.map((p) => formatPostData(p));
      cacheRemotePosts(sanitized);
      return { posts: sanitized, fromCache, cachedAt };
    }
  }

  // Local/Test fallback
  const blocked = new Set(getBlockedUsers());
  const local = getLocalPosts()
    .filter((p) => p.status === 'open' && !isPostExpired(p) && !blocked.has(p.user_id))
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, limit);

  return { posts: local, fromCache: false, cachedAt: null };
}

/**
 * Get open posts for a specific sport with filters & pagination (for Discovery page)
 */
export async function getPostsBySport({
  sport,
  skill = null,
  place = null,
  timeframe = 'all', // 'today', 'week', 'all'
  page = 0,
  pageSize = 20
}) {
  const sb = getSupabase();
  const today = new Date();
  const todayStr = localDateStr(today);
  const { from, to } = getPaginationRange(page, pageSize);

  if (sb) {
    const cacheKey = `posts:sport:${sport}:${skill || 'any'}:${place || 'any'}:${timeframe}:${page}`;
    const { data, fromCache, cachedAt, error } = await queryWithRetry({
      table: 'posts',
      queryName: `getPostsBySport_${sport}`,
      cacheKey,
      queryFn: async (client) => {
        let q = client
          .from('posts')
          .select(`
            id,
            user_id,
            sport,
            skill_level,
            place,
            scheduled_date,
            time_slot,
            note,
            status,
            created_at,
            poster:public_profiles!posts_user_id_fkey(full_name, photo_url, sports_ratings)
          `, { count: 'exact' })
          .eq('sport', sport)
          .eq('status', 'open')
          .gte('scheduled_date', todayStr);

        if (skill && skill !== 'all') {
          q = q.eq('skill_level', skill);
        }
        if (place && place !== 'all') {
          q = q.ilike('place', `%${place}%`);
        }
        if (timeframe === 'today') {
          q = q.eq('scheduled_date', todayStr);
        } else if (timeframe === 'week') {
          const weekLater = localDateStr(new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000));
          q = q.lte('scheduled_date', weekLater);
        }

        return q
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to);
      }
    });

    if (!error && Array.isArray(data)) {
      const posts = data.map((p) => formatPostData(p));
      cacheRemotePosts(posts);
      return {
        posts,
        hasMore: data.length === pageSize,
        fromCache,
        cachedAt,
        error: null
      };
    }
  }

  // Fallback to local posts
  const blocked = new Set(getBlockedUsers());
  let filtered = getLocalPosts().filter(
    (p) => p.sport === sport && (p.status === 'open' || !p.status) && !isPostExpired(p) && !blocked.has(p.user_id)
  );
  if (skill && skill !== 'all') filtered = filtered.filter((p) => p.skill_level === skill);
  if (place && place !== 'all') filtered = filtered.filter((p) => (p.place || '').toLowerCase().includes(place.toLowerCase()));
  if (timeframe === 'today') filtered = filtered.filter((p) => p.scheduled_date === todayStr);
  if (timeframe === 'week') {
    const weekLater = localDateStr(new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000));
    filtered = filtered.filter((p) => p.scheduled_date <= weekLater);
  }
  filtered.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  const paginated = filtered.slice(from, to + 1).map((p) => formatPostData(p));
  return {
    posts: paginated,
    hasMore: filtered.length > to + 1,
    // Only a "cached" fallback when a real backend was configured but failed
    fromCache: Boolean(sb),
    cachedAt: Date.now(),
    error: null
  };
}

/**
 * Format post record safely
 */
function formatPostData(raw) {
  if (!raw) return null;
  const poster = raw.poster || {};
  const ratings = poster.sports_ratings || {};
  const sportRating = ratings[raw.sport] || 1000;

  return {
    id: raw.id,
    user_id: raw.user_id,
    sport: raw.sport,
    skill_level: raw.skill_level || 'all',
    place: raw.place || 'Local Venue',
    scheduled_date: raw.scheduled_date,
    time_slot: raw.time_slot || 'Anytime',
    note: raw.note || '',
    status: raw.status || 'open',
    created_at: raw.created_at || new Date().toISOString(),
    poster_name: poster.full_name || raw.poster_name || 'Player',
    poster_photo: poster.photo_url || raw.poster_photo || null,
    poster_rating: raw.poster_rating || sportRating
  };
}

/**
 * Create a new game post
 */
export async function createPost({
  sport,
  skill_level,
  place,
  scheduled_date,
  time_slot,
  note = ''
}) {
  const user = await getCurrentUser();
  const profile = await getCurrentProfile();
  if (!user || !profile) {
    throw new Error('You must be signed in to post a game.');
  }

  // Admin decisions: suspended / banned players can't post (DB trigger enforces too)
  await assertCanPlay('post games');

  // Validate fields
  if (!sport) throw new Error('Please select a sport.');
  if (!skill_level) throw new Error('Please select a skill level.');
  if (!place || place.trim().length < 2) throw new Error('Please enter a place or venue.');
  if (!scheduled_date) throw new Error('Please select a game date.');
  if (!time_slot) throw new Error('Please select a time slot.');

  // R11: Cannot post for a time in the past
  if (String(scheduled_date).slice(0, 10) < localDateStr()) {
    throw new Error('Cannot schedule a game for a past date.');
  }

  // R16: User can only post sports configured in their profile experience
  const userSports = Array.isArray(profile.sports_experience)
    ? profile.sports_experience.map((s) => s.sport)
    : [];
  if (userSports.length > 0 && !userSports.includes(sport)) {
    throw new Error(`Please add ${sport} to your sports profile before posting.`);
  }

  // Check rate limits & duplicate posts (R12 & R26)
  const local = getLocalPosts();
  const openCountForSport = local.filter(
    (p) => p.user_id === user.id && p.sport === sport && p.status === 'open' && !isPostExpired(p)
  ).length;
  if (openCountForSport >= 5) {
    throw new Error(`Limit reached: You cannot have more than 5 open ${sport} posts simultaneously.`);
  }

  const isDuplicate = local.some(
    (p) =>
      p.user_id === user.id &&
      p.sport === sport &&
      p.place.toLowerCase() === place.trim().toLowerCase() &&
      p.scheduled_date === scheduled_date &&
      p.time_slot === time_slot &&
      p.status === 'open'
  );
  if (isDuplicate) {
    throw new Error('You already have an open game post for this sport, place and time.');
  }

  const postRecord = {
    id: `post-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
    user_id: user.id,
    sport,
    skill_level,
    place: place.trim(),
    scheduled_date,
    time_slot,
    note: (note || '').trim().slice(0, 140),
    status: 'open',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  const sb = getSupabase();
  if (sb) {
    try {
      const { data, error } = await mutateWithTimeout({
        table: 'posts',
        mutationName: 'createPost',
        mutateFn: (client) =>
          client
            .from('posts')
            .insert({
              user_id: user.id,
              sport,
              skill_level,
              place: postRecord.place,
              scheduled_date,
              time_slot,
              note: postRecord.note,
              status: 'open'
            })
            .select()
            .single()
      });

      if (error) throw error;
      if (data) {
        postRecord.id = data.id;
      }
    } catch (err) {
      if (isRuleRejection(err)) throw new Error(err.message);
      // In cloud mode a post that only lives on this device is invisible to
      // everyone else, so fail loudly instead of pretending it was posted.
      if (!isDemoMode()) {
        console.error('[APEX Posts] Supabase insert failed:', err);
        throw new Error(`Could not publish your post: ${err?.message || 'network error'}. Please try again.`);
      }
      console.warn('[APEX Posts] Supabase insert error, persisting to local cache:', err);
    }
  }

  // Always sync to local storage cache
  const latestLocal = getLocalPosts();
  latestLocal.unshift({
    ...postRecord,
    poster_name: profile.full_name || 'Player',
    poster_photo: profile.photo_url || null,
    poster_rating: profile.sports_ratings?.[sport] || 1000
  });
  saveLocalPosts(latestLocal);

  return postRecord;
}

/**
 * Update an existing post (Edit details)
 */
export async function updatePost(postId, updates) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be logged in to update a post.');

  // R8: Cannot edit sport, time or place once matched or cancelled
  const local = getLocalPosts();
  const existing = local.find((p) => p.id === postId);
  if (existing && existing.status !== 'open') {
    throw new Error('Cannot edit a post that has already been matched or cancelled.');
  }

  const sb = getSupabase();
  if (sb) {
    try {
      await mutateWithTimeout({
        table: 'posts',
        mutationName: `updatePost_${postId}`,
        mutateFn: (client) =>
          client
            .from('posts')
            .update({
              ...updates,
              updated_at: new Date().toISOString()
            })
            .eq('id', postId)
            .eq('user_id', user.id)
      });
    } catch (e) {
      console.warn('[APEX Posts] updatePost error:', e);
    }
  }

  // Update local copy
  const updatedLocal = getLocalPosts();
  const idx = updatedLocal.findIndex((p) => p.id === postId && p.user_id === user.id);
  if (idx !== -1) {
    updatedLocal[idx] = { ...updatedLocal[idx], ...updates, updated_at: new Date().toISOString() };
    saveLocalPosts(updatedLocal);
  }
}

/**
 * Cancel a post
 */
export async function cancelPost(postId) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be logged in to cancel a post.');

  const sb = getSupabase();
  if (sb) {
    try {
      const { error: rpcErr } = await mutateWithTimeout({
        table: 'posts',
        mutationName: `rpc_cancel_post_${postId}`,
        cacheKeyToInvalidate: 'posts:',
        mutateFn: (client) => client.rpc('rpc_cancel_post', { p_post_id: postId })
      });

      if (rpcErr) {
        await mutateWithTimeout({
          table: 'posts',
          mutationName: `cancelPost_${postId}`,
          mutateFn: (client) =>
            client
              .from('posts')
              .update({ status: 'cancelled', updated_at: new Date().toISOString() })
              .eq('id', postId)
              .eq('user_id', user.id)
        });
      }
    } catch (e) {
      console.warn('[APEX Posts] cancelPost error:', e);
    }
  }

  // Update local
  const local = getLocalPosts();
  const idx = local.findIndex((p) => p.id === postId);
  if (idx !== -1) {
    local[idx].status = 'cancelled';
    saveLocalPosts(local);
  }

  // Auto-decline any pending requests locally to match rpc_cancel_post
  try {
    const rawReqs = localStorage.getItem('apex_local_requests');
    if (rawReqs) {
      const reqs = JSON.parse(rawReqs);
      let changed = false;
      reqs.forEach((r) => {
        if (r.post_id === postId && r.status === 'pending') {
          r.status = 'declined';
          changed = true;
        }
      });
      if (changed) {
        localStorage.setItem('apex_local_requests', JSON.stringify(reqs));
      }
    }
  } catch (e) {}
}

/**
 * Subscribe to realtime changes on all posts (Home: counts + recent row)
 */
export function subscribeToAllPosts(onEvent) {
  return subscribeToTable({ table: 'posts', onEvent, onReconnect: onEvent });
}

/**
 * Subscribe to realtime updates for a sport's posts
 */
export function subscribeToSportPosts(sport, onEvent) {
  return subscribeToTable({
    table: 'posts',
    filter: `sport=eq.${sport}`,
    onEvent: (payload) => {
      console.log(`[APEX Realtime] Post change on sport ${sport}:`, payload.eventType);
      onEvent(payload);
    }
  });
}
