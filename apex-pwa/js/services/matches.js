/**
 * APEX Matches & Requests Service
 * 
 * - Requests Inbox: Poster accepts or declines
 * - Accepting creates Match, marks post as 'matched', and unlocks 1v1 chat
 * - Agree venue & time inside the match
 * - Result reporting & opponent confirmation
 * - Automatic Elo calculation & profile rating update upon confirmation
 * - In-app notification triggers
 */

import {
  queryWithRetry,
  mutateWithTimeout,
  getSupabase,
  getApiClient,
  clearMemoryCache,
  callRpcStrict,
  friendlyDbMessage,
  isDuplicateKeyError,
  isRetryableDbError
} from '../db.js';
import { getCurrentUser, getCurrentProfile, isDemoMode, calculateProfileCompletion, getLocalProfileById, applyConfirmedRating } from '../auth.js';
import { calculateEloChange } from './elo.js';
import { newMessageId as newUuid } from './chat-store.js';
import { localDateStr, formatDateLabel, formatSlotLabel } from '../components.js';
import { createNotification } from './notifications.js';
import { assertCanPlay, getPlatformRules, isRuleRejection } from './account.js';

const LOCAL_REQUESTS_KEY = 'apex_local_requests';
const LOCAL_MATCHES_KEY = 'apex_local_matches';

function getLocal(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function saveLocal(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch (e) {}
}

const isUuid = (v) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

/**
 * Cloud mode: Supabase is configured and the player is signed in for real.
 * Every match/request action then runs as ONE database function that checks
 * the whole state machine. It either succeeds or throws a clear error; the
 * local cache is only refreshed from the server afterwards, never written
 * optimistically, so the screen can't show something that didn't happen.
 */
function isCloud() {
  return Boolean(getSupabase()) && !isDemoMode();
}

function clearMatchCaches() {
  clearMemoryCache('requests:');
  clearMemoryCache('matches:');
  clearMemoryCache('posts:');
  clearMemoryCache('notifs:');
  clearMemoryCache('messages:');
}

/** Run a match RPC; on a timeout, re-read the match so the caller sees the real state. */
async function runMatchRpc(fnName, args, matchId, fallback) {
  try {
    const row = await callRpcStrict(fnName, args, { fallback });
    clearMatchCaches();
    if (row && row.id) mergeLocal(LOCAL_MATCHES_KEY, [row]);
    await syncMatchToLocal(matchId);
    return getLocal(LOCAL_MATCHES_KEY).find((m) => m.id === matchId) || row;
  } catch (err) {
    clearMatchCaches();
    await syncMatchToLocal(matchId);
    throw err;
  }
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/** Upsert rows into a local cache by id (remote fields win). */
function mergeLocal(key, rows) {
  if (!Array.isArray(rows) || !rows.length) return;
  const local = getLocal(key);
  rows.forEach((row) => {
    if (!row?.id) return;
    const i = local.findIndex((x) => x.id === row.id);
    if (i === -1) local.unshift(row);
    else local[i] = { ...local[i], ...row };
  });
  saveLocal(key, local);
}

const MATCH_COLUMNS = 'id, post_id, player1_id, player2_id, sport, venue, scheduled_date, time_slot, status, result_status, reported_winner_id, reported_by_id, confirmed_by_id, rating_delta, player1_rating_before, player1_rating_after, player2_rating_before, player2_rating_after, created_at, completed_at';

function matchRowToLocal(m) {
  const { p1, p2, ...rest } = m;
  return {
    ...rest,
    player1_name: p1?.full_name || undefined,
    player1_photo: p1?.photo_url || null,
    player2_name: p2?.full_name || undefined,
    player2_photo: p2?.photo_url || null
  };
}

/**
 * Pull the latest copy of a match from the backend into the local cache.
 * Matches created on the other player's phone, or changed by them, are
 * otherwise missing or stale here, and every match action reads the cache.
 */
export async function syncMatchToLocal(matchId) {
  const sb = getApiClient();
  if (!sb || !isUuid(matchId)) return;
  try {
    const { data } = await sb
      .from('matches')
      .select(`${MATCH_COLUMNS}, p1:public_profiles!matches_player1_id_fkey(full_name, photo_url), p2:public_profiles!matches_player2_id_fkey(full_name, photo_url)`)
      .eq('id', matchId)
      .maybeSingle();
    if (data) mergeLocal(LOCAL_MATCHES_KEY, [matchRowToLocal(data)]);
  } catch (e) {
    console.warn('[APEX Matches] syncMatchToLocal failed:', e);
  }
}

/** Cancel an active match (used by the chat's safety menu). */
export async function cancelMatchCloud(matchId, reason) {
  return runMatchRpc('rpc_cancel_match', { p_match_id: matchId, p_reason: reason || null }, matchId,
    'Could not cancel the match. Please try again.');
}

/** Same as syncMatchToLocal, for a match request. */
async function syncRequestToLocal(requestId) {
  const sb = getApiClient();
  if (!sb || !isUuid(requestId)) return;
  try {
    const { data } = await sb
      .from('requests')
      .select('id, post_id, requester_id, poster_id, sport, status, created_at, requester:public_profiles!requests_requester_id_fkey(full_name, photo_url, sports_ratings), post:posts!requests_post_id_fkey(place, scheduled_date, time_slot, status)')
      .eq('id', requestId)
      .maybeSingle();
    if (data) mergeLocal(LOCAL_REQUESTS_KEY, [requestRowToLocal(data)]);
  } catch (e) {
    console.warn('[APEX Matches] syncRequestToLocal failed:', e);
  }
}

function requestRowToLocal(r) {
  return {
    id: r.id,
    post_id: r.post_id,
    requester_id: r.requester_id,
    poster_id: r.poster_id,
    sport: r.sport,
    status: r.status,
    created_at: r.created_at,
    requester_name: r.requester?.full_name || 'Player',
    requester_photo: r.requester?.photo_url || null,
    requester_rating: r.requester?.sports_ratings?.[r.sport] || 1000,
    poster_name: r.poster?.full_name || undefined,
    place: r.post?.place || undefined,
    scheduled_date: r.post?.scheduled_date || undefined,
    time_slot: r.post?.time_slot || undefined
  };
}

/**
 * Live mode: merge rows just read from the server into the local cache.
 * The guards in respondToRequest / sendChatMessage / report & confirm look
 * rows up locally; without this, a request created on the OTHER player's
 * device (or a match made there) was "not found" on this one.
 */
/**
 * Send a match request to a post
 */
export async function sendMatchRequest({ postId, posterId, sport, postDetails = {} }) {
  const user = await getCurrentUser();
  const profile = await getCurrentProfile();
  if (!user || !profile) throw new Error('Must be signed in to request a match.');

  // Admin decisions: suspended / banned players can't send requests (DB trigger enforces too)
  await assertCanPlay('send match requests');

  // Resolve poster + game details from the post itself (single source of truth)
  const sourcePost = getLocal('apex_local_posts').find((p) => p.id === postId) || null;
  if (sourcePost) {
    posterId = sourcePost.user_id || posterId;
    sport = sport || sourcePost.sport;
    postDetails = {
      place: sourcePost.place,
      scheduled_date: sourcePost.scheduled_date,
      time_slot: sourcePost.time_slot,
      poster_name: sourcePost.poster_name,
      ...postDetails
    };
  }
  if (!posterId) {
    throw new Error('This post is no longer available.');
  }

  // R1: A user cannot request their own post
  if (user.id === posterId) {
    throw new Error('You cannot request your own post.');
  }

  // I11: User must have completed 100% of their profile
  if (calculateProfileCompletion(profile) < 100) {
    throw new Error('Please complete 100% of your profile before requesting a match.');
  }

  // R16: Cannot request a sport not in profile
  const userSports = Array.isArray(profile.sports_experience)
    ? profile.sports_experience.map((s) => s.sport)
    : [];
  if (userSports.length > 0 && sport && !userSports.includes(sport)) {
    throw Object.assign(new Error(`Please add ${sport} to your sports profile before sending a request.`), { code: 'SPORT_NOT_ADDED', sport });
  }

  if (isCloud()) {
    return sendMatchRequestCloud({ user, profile, postId, posterId, sport, postDetails });
  }

  // R6: Cannot request a post that is matched, cancelled or expired
  const allPosts = getLocal('apex_local_posts');
  const targetPost = allPosts.find((p) => p.id === postId);
  if (targetPost) {
    if (targetPost.status !== 'open') {
      throw new Error(`This post is ${targetPost.status} and can no longer be requested.`);
    }
    if (targetPost.scheduled_date && targetPost.scheduled_date < localDateStr()) {
      throw new Error('This post has expired and can no longer be requested.');
    }
  }

  const local = getLocal(LOCAL_REQUESTS_KEY);

  // R9: Cannot request while already having a pending request on it
  const alreadyPending = local.some(
    (r) => r.post_id === postId && r.requester_id === user.id && r.status === 'pending'
  );
  if (alreadyPending) {
    throw new Error('You already have a pending request for this match.');
  }

  // R26: Request rate limit (max 30 requests per hour)
  const oneHourAgo = Date.now() - 3600000;
  const recentReqs = local.filter(
    (r) => r.requester_id === user.id && new Date(r.created_at).getTime() > oneHourAgo
  );
  if (recentReqs.length >= 30) {
    throw new Error('Rate limit reached: Maximum 30 match requests per hour.');
  }

  // Admin rule (Matchmaking → Engine settings): cap on open requests per player.
  // A request only counts while it is younger than the admin's expiry window.
  const rules = await getPlatformRules();
  const expiryCutoff = Date.now() - rules.request_expiry_hours * 3600000;
  const openMine = local.filter(
    (r) => r.requester_id === user.id && r.status === 'pending' && new Date(r.created_at).getTime() > expiryCutoff
  ).length;
  if (openMine >= rules.max_pending_requests) {
    throw new Error(`You already have ${openMine} open request${openMine === 1 ? '' : 's'} (limit ${rules.max_pending_requests}). Wait for replies or cancel one first.`);
  }

  const reqRecord = {
    id: `req-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    post_id: postId,
    requester_id: user.id,
    poster_id: posterId,
    sport,
    status: 'pending',
    created_at: new Date().toISOString(),
    requester_name: profile.full_name || 'Player',
    requester_photo: profile.photo_url || null,
    requester_rating: profile.sports_ratings?.[sport] || 1000,
    poster_name: postDetails.poster_name || getLocalProfileById(posterId)?.full_name || 'Player',
    place: postDetails.place || 'Local Venue',
    scheduled_date: postDetails.scheduled_date || localDateStr(),
    time_slot: postDetails.time_slot || 'Anytime'
  };

  const sb = getApiClient();
  if (sb) {
    try {
      const { data, error } = await mutateWithTimeout({
        table: 'requests',
        mutationName: 'sendMatchRequest',
        cacheKeyToInvalidate: `requests:${user.id}`,
        mutateFn: (client) =>
          client
            .from('requests')
            .insert({
              post_id: postId,
              requester_id: user.id,
              poster_id: posterId,
              sport,
              status: 'pending'
            })
            .select('id, post_id, requester_id, poster_id, sport, status, created_at')
            .single()
      });

      if (error) throw error;
      if (data) reqRecord.id = data.id;
    } catch (e) {
      if (isRuleRejection(e)) throw new Error(e.message);
      // In cloud mode a request saved only on this device never reaches the
      // other player, so surface the failure instead of faking success.
      if (!isDemoMode()) {
        console.error('[APEX Matches] Remote request insert failed:', e);
        throw new Error(`Could not send your request: ${e?.message || 'network error'}. Please try again.`);
      }
      console.warn('[APEX Matches] Remote request insert warning, saving locally:', e);
    }
  }

  // Local sync
  const latestLocal = getLocal(LOCAL_REQUESTS_KEY);
  // Avoid duplicates
  const exists = latestLocal.some((r) => r.post_id === postId && r.requester_id === user.id && r.status === 'pending');
  if (!exists) {
    latestLocal.unshift(reqRecord);
    saveLocal(LOCAL_REQUESTS_KEY, latestLocal);
  }

  // Notify poster
  await createNotification({
    userId: posterId,
    type: 'new_request',
    title: 'New Match Request!',
    body: `${profile.full_name || 'A player'} wants to play 1v1 ${sport}!`,
    data: { request_id: reqRecord.id, post_id: postId }
  });

  return reqRecord;
}

/**
 * Cloud request: the database checks the post (open, not expired, not your
 * own), duplicates, blocks and the admin pending-request cap, and takes the
 * poster and sport from the post itself. The request id is generated here so
 * a retry after a network blip can't create a second request.
 */
async function sendMatchRequestCloud({ user, profile, postId, posterId, sport, postDetails }) {
  const id = newUuid();
  const row = { id, post_id: postId, requester_id: user.id, poster_id: posterId, sport, status: 'pending' };
  let lastError = null;
  let saved = null;

  for (let attempt = 1; attempt <= 3 && !saved; attempt++) {
    const { data, error } = await mutateWithTimeout({
      table: 'requests',
      mutationName: 'sendMatchRequest',
      mutateFn: (client) =>
        client.from('requests').insert(row).select('id, post_id, requester_id, poster_id, sport, status, created_at').single()
    });
    if (!error && data) {
      saved = data;
      break;
    }
    if (isDuplicateKeyError(error)) {
      // requests_pkey: an earlier attempt already saved this exact request
      if (/requests_pkey/.test(String(error?.message || error?.details?.message || ''))) {
        await syncRequestToLocal(id);
        saved = getLocal(LOCAL_REQUESTS_KEY).find((r) => r.id === id) || { ...row, created_at: new Date().toISOString() };
        break;
      }
      throw new Error('You already have a pending request for this game.');
    }
    lastError = error;
    if (!isRetryableDbError(error)) break;
    if (attempt < 3) await sleepMs(600 * attempt);
  }

  if (!saved) {
    const err = new Error(friendlyDbMessage(lastError, 'Could not send your request. Please try again.', 'You can’t request this game.'));
    err.code = lastError?.code;
    throw err;
  }

  clearMatchCaches();
  const reqRecord = {
    ...saved,
    requester_name: profile.full_name || 'Player',
    requester_photo: profile.photo_url || null,
    requester_rating: profile.sports_ratings?.[saved.sport] || 1000,
    poster_name: postDetails.poster_name || 'Player',
    place: postDetails.place || undefined,
    scheduled_date: postDetails.scheduled_date || undefined,
    time_slot: postDetails.time_slot || undefined
  };
  Object.keys(reqRecord).forEach((k) => reqRecord[k] === undefined && delete reqRecord[k]);
  mergeLocal(LOCAL_REQUESTS_KEY, [reqRecord]);
  // The poster is notified by the database (trg_requests_notify_poster)
  return reqRecord;
}

/**
 * Convenient alias for requesting a match from a post
 */
export async function requestMatch(postId, sport, posterId = null) {
  let post = getLocal('apex_local_posts').find((p) => p.id === postId) || null;

  // Posts by other players come from the backend and are not in this device's
  // local cache, so look the post up remotely to find who posted it.
  if (!post) {
    const sb = getApiClient();
    if (sb) {
      try {
        const { data } = await sb
          .from('posts')
          .select('id, user_id, sport, place, scheduled_date, time_slot, status, poster:public_profiles!posts_user_id_fkey(full_name)')
          .eq('id', postId)
          .maybeSingle();
        if (data) {
          if (data.status && data.status !== 'open') {
            throw new Error(`This post is ${data.status} and can no longer be requested.`);
          }
          post = data;
        }
      } catch (e) {
        if (e instanceof Error && /can no longer be requested/.test(e.message)) throw e;
        console.warn('[APEX Matches] Remote post lookup failed:', e);
      }
    }
  }

  return sendMatchRequest({
    postId,
    posterId: post?.user_id || posterId,
    sport: sport || post?.sport,
    postDetails: post ? {
      place: post.place,
      scheduled_date: post.scheduled_date,
      time_slot: post.time_slot,
      poster_name: post.poster?.full_name || post.poster_name
    } : {}
  });
}

/**
 * Get requests inbox (both incoming and sent requests)
 */
export async function getRequestsInbox() {
  const user = await getCurrentUser();
  if (!user) return { incoming: [], sent: [] };

  const sb = getApiClient();
  if (sb) {
    const { data } = await queryWithRetry({
      table: 'requests',
      queryName: 'getRequestsInbox',
      cacheKey: `requests:${user.id}`,
      ttlMs: 3000,
      queryFn: async (client) => {
        return client
          .from('requests')
          .select(`
            id,
            post_id,
            requester_id,
            poster_id,
            sport,
            status,
            created_at,
            updated_at,
            requester:public_profiles!requests_requester_id_fkey(full_name, photo_url, sports_ratings),
            poster:public_profiles!requests_poster_id_fkey(full_name, photo_url, sports_ratings),
            post:posts!requests_post_id_fkey(place, scheduled_date, time_slot)
          `)
          .or(`poster_id.eq.${user.id},requester_id.eq.${user.id}`)
          .order('created_at', { ascending: false });
      }
    });

    if (Array.isArray(data)) {
      mergeLocal(
        LOCAL_REQUESTS_KEY,
        data.map(({ requester, poster, post, ...row }) => row)
      );
      const incoming = [];
      const sent = [];

      data.forEach((r) => {
        const item = {
          id: r.id,
          post_id: r.post_id,
          requester_id: r.requester_id,
          poster_id: r.poster_id,
          sport: r.sport,
          status: r.status,
          created_at: r.created_at,
          requester_name: r.requester?.full_name || 'Player',
          requester_photo: r.requester?.photo_url || null,
          requester_rating: r.requester?.sports_ratings?.[r.sport] || 1000,
          poster_name: r.poster?.full_name || 'Poster',
          poster_photo: r.poster?.photo_url || null,
          place: r.post?.place || 'Venue',
          scheduled_date: r.post?.scheduled_date || null,
          time_slot: r.post?.time_slot || 'Slot',
          updated_at: r.updated_at || r.created_at
        };

        if (r.poster_id === user.id) incoming.push(item);
        else sent.push(item);
      });

      // Cache so accept/decline/cancel (which read the local cache) work for
      // requests that were created on the other player's phone.
      mergeLocal(LOCAL_REQUESTS_KEY, data.map((r) => {
        const row = requestRowToLocal(r);
        Object.keys(row).forEach((k) => row[k] === undefined && delete row[k]);
        return row;
      }));
      return { incoming, sent };
    }
  }

  // Local fallback
  const local = getLocal(LOCAL_REQUESTS_KEY);
  const incoming = local.filter((r) => r.poster_id === user.id);
  const sent = local.filter((r) => r.requester_id === user.id);
  return { incoming, sent };
}

/**
 * Respond to a match request (Accept or Decline)
 */
export async function respondToRequest(requestId, accept = true) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be signed in to respond to a request.');

  if (isCloud()) {
    return accept ? acceptRequestCloud(requestId) : declineRequestCloud(requestId);
  }

  await syncRequestToLocal(requestId);
  const localReqs = getLocal(LOCAL_REQUESTS_KEY);
  const req = localReqs.find((r) => r.id === requestId);
  if (!req) throw new Error('Request not found.');

  // R2: Only post author can accept or decline
  if (req.poster_id !== user.id) {
    throw new Error('Only the post author can respond to this request.');
  }

  // R3: Cannot match with yourself
  if (req.poster_id === req.requester_id) {
    throw new Error('Cannot match with yourself.');
  }

  // R10 & R6: Cannot accept non-pending request
  if (req.status !== 'pending') {
    throw new Error(`Cannot respond to a request that is already ${req.status}.`);
  }

  // R7: Cannot accept a request after the post time has passed or post was cancelled/matched
  const allPosts = getLocal('apex_local_posts');
  const targetPost = allPosts.find((p) => p.id === req.post_id);
  if (targetPost) {
    if (targetPost.status === 'cancelled' || targetPost.status === 'matched') {
      throw new Error(`Cannot accept a request for a ${targetPost.status} post.`);
    }
    if (targetPost.scheduled_date && targetPost.scheduled_date < localDateStr()) {
      throw new Error('Cannot accept a request after the scheduled date has passed.');
    }
  }

  // Use the post's date/slot as the match schedule
  const matchDate = targetPost?.scheduled_date || req.scheduled_date || localDateStr();
  const matchSlot = targetPost?.time_slot || req.time_slot || 'Agreed Time';

  // R15: Prevent duplicate matches for the same post
  if (accept) {
    const localMatches = getLocal(LOCAL_MATCHES_KEY);
    const existingMatch = localMatches.find((m) => m.post_id === req.post_id && m.status === 'active');
    if (existingMatch) {
      throw new Error('This post already has an active match.');
    }

    // R13: Check double-booking for the same date AND time slot
    const isDoubleBooked = localMatches.some(
      (m) =>
        m.status === 'active' &&
        m.time_slot === matchSlot &&
        (m.scheduled_date || matchDate) === matchDate &&
        (m.player1_id === user.id ||
          m.player2_id === user.id ||
          m.player1_id === req.requester_id ||
          m.player2_id === req.requester_id)
    );
    if (isDoubleBooked) {
      throw new Error('Double booking conflict: Overlapping active match already exists for this time slot.');
    }
  }

  const newStatus = accept ? 'accepted' : 'declined';
  req.status = newStatus;
  req.updated_at = new Date().toISOString();

  // I6 & R14: Auto-decline other pending requests for the same post on accept
  if (accept) {
    localReqs.forEach((other) => {
      if (other.post_id === req.post_id && other.id !== req.id && other.status === 'pending') {
        other.status = 'declined';
        other.updated_at = new Date().toISOString();
      }
    });

    // Mark post matched locally
    const posts = getLocal('apex_local_posts');
    const pIdx = posts.findIndex((p) => p.id === req.post_id);
    if (pIdx !== -1) {
      posts[pIdx].status = 'matched';
      saveLocal('apex_local_posts', posts);
    }
  }

  saveLocal(LOCAL_REQUESTS_KEY, localReqs);

  const sb = getApiClient();
  let createdMatch = null;

  if (sb) {
    try {
      if (accept && req) {
        // 2.1 & 2.3: Atomic RPC execution with row-level locks
        const { data: rpcRes, error: rpcErr } = await mutateWithTimeout({
          table: 'matches',
          mutationName: `rpc_accept_match_request_${requestId}`,
          cacheKeyToInvalidate: 'matches:',
          mutateFn: (client) => client.rpc('rpc_accept_match_request', { p_request_id: requestId })
        });

        if (!rpcErr && rpcRes && rpcRes.match_id) {
          createdMatch = { id: rpcRes.match_id };
          clearMemoryCache('requests:');
          clearMemoryCache('matches:');
          clearMemoryCache('posts:');
          clearMemoryCache('notifs:');
        } else {
          // Standard client fallback if RPC not installed
          await mutateWithTimeout({
            table: 'requests',
            mutationName: `respondToRequest_${requestId}`,
            cacheKeyToInvalidate: 'requests:',
            mutateFn: (client) =>
              client
                .from('requests')
                .update({ status: newStatus, updated_at: new Date().toISOString() })
                .eq('id', requestId)
          });

          await mutateWithTimeout({
            table: 'posts',
            mutationName: `markPostMatched_${req.post_id}`,
            cacheKeyToInvalidate: 'posts:',
            mutateFn: (client) =>
              client.from('posts').update({ status: 'matched', updated_at: new Date().toISOString() }).eq('id', req.post_id)
          });

          const { data: matchData } = await mutateWithTimeout({
            table: 'matches',
            mutationName: `createMatch_${req.post_id}`,
            cacheKeyToInvalidate: 'matches:',
            mutateFn: (client) =>
              client
                .from('matches')
                .insert({
                  post_id: req.post_id,
                  player1_id: req.poster_id,
                  player2_id: req.requester_id,
                  sport: req.sport,
                  venue: req.place || 'Agreed Court',
                  scheduled_date: matchDate,
                  time_slot: matchSlot,
                  status: 'active',
                  result_status: 'none'
                })
                .select('id, post_id, player1_id, player2_id, sport, venue, status, result_status, created_at')
                .single()
          });

          createdMatch = matchData;
        }
      } else {
        await mutateWithTimeout({
          table: 'requests',
          mutationName: `respondToRequest_${requestId}`,
          cacheKeyToInvalidate: 'requests:',
          mutateFn: (client) =>
            client
              .from('requests')
              .update({ status: newStatus, updated_at: new Date().toISOString() })
              .eq('id', requestId)
        });
      }
    } catch (e) {
      console.warn('[APEX Matches] respondToRequest error:', e);
    }
  }

  if (accept && req) {
    // Create local match
    const localMatches = getLocal(LOCAL_MATCHES_KEY);
    const matchId = createdMatch?.id || `match-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    const posterProfile = await getCurrentProfile();
    const newMatch = {
      id: matchId,
      post_id: req.post_id,
      player1_id: req.poster_id,
      player2_id: req.requester_id,
      sport: req.sport,
      venue: targetPost?.place || req.place || 'Agreed Court',
      scheduled_date: matchDate,
      time_slot: matchSlot,
      status: 'active',
      result_status: 'none',
      player1_name: posterProfile?.full_name || 'Poster',
      player1_photo: posterProfile?.photo_url || null,
      player2_name: req.requester_name || 'Requester',
      player2_photo: req.requester_photo || null,
      created_at: new Date().toISOString()
    };
    localMatches.unshift(newMatch);
    saveLocal(LOCAL_MATCHES_KEY, localMatches);

    // Notify requester
    await createNotification({
      userId: req.requester_id,
      type: 'request_accepted',
      title: 'Match Accepted! 🏸',
      body: `${posterProfile?.full_name || 'The poster'} accepted your ${req.sport} challenge. 1v1 chat is now unlocked.`,
      data: { match_id: matchId }
    });

    return newMatch;
  } else if (!accept && req) {
    await createNotification({
      userId: req.requester_id,
      type: 'request_declined',
      title: 'Match Request Declined',
      body: `Your request for ${req.sport} could not be accepted this time.`,
      data: { post_id: req.post_id }
    });
  }

  return null;
}

/** The match created for an accepted request, if any (used after a timeout). */
async function findMatchForRequest(requestId) {
  await syncRequestToLocal(requestId);
  const req = getLocal(LOCAL_REQUESTS_KEY).find((r) => r.id === requestId);
  if (!req || req.status !== 'accepted') return null;
  const sb = getSupabase();
  try {
    const { data } = await sb
      .from('matches')
      .select('id')
      .eq('post_id', req.post_id)
      .eq('player2_id', req.requester_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    return data?.id || null;
  } catch (e) {
    return null;
  }
}

async function acceptRequestCloud(requestId) {
  let matchId = null;
  try {
    const res = await callRpcStrict('rpc_accept_match_request', { p_request_id: requestId }, {
      fallback: 'Could not accept the request. Please try again.'
    });
    matchId = res?.match_id || null;
  } catch (err) {
    clearMatchCaches();
    // The server may have finished after we stopped waiting: check before reporting failure
    if (err.isTimeout) matchId = await findMatchForRequest(requestId);
    if (!matchId) {
      await syncRequestToLocal(requestId);
      throw err;
    }
  }
  clearMatchCaches();
  await Promise.all([syncMatchToLocal(matchId), syncRequestToLocal(requestId)]);
  return getLocal(LOCAL_MATCHES_KEY).find((m) => m.id === matchId) || { id: matchId };
}

async function declineRequestCloud(requestId) {
  try {
    await callRpcStrict('rpc_decline_match_request', { p_request_id: requestId }, {
      fallback: 'Could not decline the request. Please try again.'
    });
  } finally {
    clearMatchCaches();
    await syncRequestToLocal(requestId);
  }
  return null;
}

/**
 * Get matches for current user
 */
export async function getMatches({ status = 'active' } = {}) {
  const user = await getCurrentUser();
  if (!user) return [];

  const sb = getApiClient();
  if (sb) {
    const { data } = await queryWithRetry({
      table: 'matches',
      queryName: `getMatches_${status}`,
      cacheKey: `matches:${user.id}:${status}`,
      ttlMs: 3000,
      queryFn: async (client) => {
        let q = client
          .from('matches')
          .select(`
            id,
            post_id,
            player1_id,
            player2_id,
            sport,
            venue,
            scheduled_date,
            time_slot,
            status,
            result_status,
            reported_winner_id,
            reported_by_id,
            confirmed_by_id,
            rating_delta,
            player1_rating_before,
            player1_rating_after,
            player2_rating_before,
            player2_rating_after,
            created_at,
            completed_at,
            p1:public_profiles!matches_player1_id_fkey(full_name, photo_url, sports_ratings),
            p2:public_profiles!matches_player2_id_fkey(full_name, photo_url, sports_ratings)
          `)
          .or(`player1_id.eq.${user.id},player2_id.eq.${user.id}`)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false });

        if (status === 'active') {
          q = q.eq('status', 'active');
        } else if (status === 'completed') {
          q = q.eq('status', 'completed');
        }
        return q;
      }
    });

    if (Array.isArray(data)) {
      mergeLocal(LOCAL_MATCHES_KEY, data.map(matchRowToLocal));
      return data.map((m) => formatMatch(m, user.id));
    }
  }

  // Local fallback
  return getLocal(LOCAL_MATCHES_KEY)
    .filter((m) => (m.player1_id === user.id || m.player2_id === user.id) && (status === 'all' || m.status === status))
    .map((m) => formatMatch(m, user.id));
}

/**
 * Format match record relative to current user
 */
function formatMatch(m, currentUserId) {
  const isP1 = m.player1_id === currentUserId;
  const opponentId = isP1 ? m.player2_id : m.player1_id;
  const opponentProfile = (isP1 ? m.p2 : m.p1) || getLocalProfileById(opponentId);
  const oppRatings = opponentProfile?.sports_ratings || {};
  const myRatingBefore = isP1 ? m.player1_rating_before : m.player2_rating_before;
  const myRatingAfter = isP1 ? m.player1_rating_after : m.player2_rating_after;

  return {
    id: m.id,
    post_id: m.post_id || null,
    sport: m.sport,
    venue: m.venue || 'Agreed Court',
    scheduled_date: m.scheduled_date || 'Today',
    time_slot: m.time_slot || 'Agreed Time',
    status: m.status,
    result_status: m.result_status || 'none',
    reported_winner_id: m.reported_winner_id,
    reported_by_id: m.reported_by_id,
    confirmed_by_id: m.confirmed_by_id,
    rating_delta: m.rating_delta || 0,
    player1_id: m.player1_id,
    player2_id: m.player2_id,
    isP1,
    opponent_id: opponentId,
    opponent_name: opponentProfile?.full_name || (isP1 ? m.player2_name : m.player1_name) || 'Opponent',
    opponent_photo: opponentProfile?.photo_url || (isP1 ? m.player2_photo : m.player1_photo) || null,
    opponent_rating: oppRatings[m.sport] || 1000,
    i_won: m.reported_winner_id ? m.reported_winner_id === currentUserId : null,
    my_rating_change:
      Number.isFinite(myRatingAfter) && Number.isFinite(myRatingBefore) ? myRatingAfter - myRatingBefore : null,
    my_rating_after: Number.isFinite(myRatingAfter) ? myRatingAfter : null,
    created_at: m.created_at,
    completed_at: m.completed_at || null
  };
}

/**
 * Agree venue and time inside match chat
 */
export async function agreeVenueAndTime(matchId, { venue, scheduled_date, time_slot }) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be signed in to update the match.');

  if (isCloud()) {
    if (String(venue || '').trim().length < 2) throw new Error('Please enter a valid venue name.');
    if (!scheduled_date) throw new Error('Please pick a date.');
    if (scheduled_date < localDateStr()) throw new Error('Match date cannot be in the past.');
    // The opponent is notified by the database (trg_matches_notify_opponent)
    return runMatchRpc('rpc_update_match_plan', {
      p_match_id: matchId,
      p_venue: String(venue).trim().slice(0, 80),
      p_scheduled_date: scheduled_date,
      p_time_slot: time_slot
    }, matchId, 'Could not update the plan. Please try again.');
  }

  await syncMatchToLocal(matchId);
  const existing = getLocal(LOCAL_MATCHES_KEY).find((m) => m.id === matchId);
  if (existing && existing.player1_id !== user.id && existing.player2_id !== user.id) {
    throw new Error('Unauthorized: You are not a participant in this match.');
  }
  if (existing && existing.status !== 'active') {
    throw new Error('This match is no longer active.');
  }
  if (venue !== undefined && String(venue).trim().length < 2) {
    throw new Error('Please enter a valid venue name.');
  }
  if (scheduled_date && scheduled_date < localDateStr()) {
    throw new Error('Match date cannot be in the past.');
  }
  venue = venue !== undefined ? String(venue).trim().slice(0, 80) : venue;

  const sb = getApiClient();
  if (sb) {
    try {
      await mutateWithTimeout({
        table: 'matches',
        mutationName: `agreeVenueAndTime_${matchId}`,
        cacheKeyToInvalidate: `matches:`,
        mutateFn: (client) =>
          client
            .from('matches')
            .update({
              venue,
              scheduled_date,
              time_slot,
              updated_at: new Date().toISOString()
            })
            .eq('id', matchId)
      });
    } catch (e) {
      console.warn('[APEX Matches] agreeVenueAndTime error:', e);
    }
  }

  await syncMatchToLocal(matchId);
  const local = getLocal(LOCAL_MATCHES_KEY);
  const match = local.find((m) => m.id === matchId);
  if (match) {
    if (venue) match.venue = venue;
    if (scheduled_date) match.scheduled_date = scheduled_date;
    if (time_slot) match.time_slot = time_slot;
    saveLocal(LOCAL_MATCHES_KEY, local);

    const opponentId = match.player1_id === user.id ? match.player2_id : match.player1_id;
    await createNotification({
      userId: opponentId,
      type: 'match_updated',
      title: 'Match details updated',
      body: `New plan: ${match.venue} · ${formatDateLabel(match.scheduled_date)} · ${formatSlotLabel(match.time_slot)}`,
      data: { match_id: matchId }
    });
  }
  return match || null;
}

/**
 * Report match result (one player reports, opponent confirms)
 */
export async function reportMatchResult(matchId, { winnerId }) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be logged in to report result.');

  if (isCloud()) {
    return runMatchRpc('rpc_report_match_result', { p_match_id: matchId, p_winner_id: winnerId }, matchId,
      'Could not report the result. Please try again.');
  }

  await syncMatchToLocal(matchId);
  const local = getLocal(LOCAL_MATCHES_KEY);
  const match = local.find((m) => m.id === matchId);
  if (!match) throw new Error('Match not found.');

  // R4: Cannot report for a match they are not part of
  if (match.player1_id !== user.id && match.player2_id !== user.id) {
    throw new Error('Unauthorized: You are not a participant in this match.');
  }

  // R24: Cannot re-report a completed match
  if (match.result_status === 'confirmed' || match.status === 'completed') {
    throw new Error('This match has already been completed.');
  }
  if (match.status === 'cancelled') {
    throw new Error('This match was cancelled.');
  }
  if (match.result_status === 'disputed') {
    throw new Error('This result is under review by APEX.');
  }
  if (winnerId !== match.player1_id && winnerId !== match.player2_id) {
    throw new Error('Winner must be one of the two players.');
  }
  if (match.result_status === 'pending_confirmation' && match.reported_by_id && match.reported_by_id !== user.id) {
    throw new Error('Your opponent already reported a result. Please confirm or dispute it.');
  }

  // R23: Result can only be reported on or after the scheduled date
  const today = localDateStr();
  if (match.scheduled_date && /^\d{4}-/.test(match.scheduled_date) && match.scheduled_date > today) {
    throw new Error('Cannot report match result before the scheduled match date.');
  }

  const sb = getApiClient();
  if (sb) {
    try {
      await mutateWithTimeout({
        table: 'matches',
        mutationName: `reportMatchResult_${matchId}`,
        cacheKeyToInvalidate: `matches:`,
        mutateFn: (client) =>
          client
            .from('matches')
            .update({
              reported_winner_id: winnerId,
              reported_by_id: user.id,
              result_status: 'pending_confirmation',
              updated_at: new Date().toISOString()
            })
            .eq('id', matchId)
      });
    } catch (e) {
      console.warn('[APEX Matches] reportMatchResult error:', e);
    }
  }

  // Local update
  const latestMatches = getLocal(LOCAL_MATCHES_KEY);
  const targetMatch = latestMatches.find((m) => m.id === matchId);
  if (targetMatch) {
    targetMatch.reported_winner_id = winnerId;
    targetMatch.reported_by_id = user.id;
    targetMatch.result_status = 'pending_confirmation';
    targetMatch.updated_at = new Date().toISOString();
    saveLocal(LOCAL_MATCHES_KEY, latestMatches);

    // Notify opponent to confirm
    const opponentId = targetMatch.player1_id === user.id ? targetMatch.player2_id : targetMatch.player1_id;
    await createNotification({
      userId: opponentId,
      type: 'result_reported',
      title: 'Confirm Match Result 🏆',
      body: 'Your opponent reported the match result. Please confirm it in chat.',
      data: { match_id: matchId }
    });
  }
}

/**
 * Confirm match result & calculate Elo automatically
 */
export async function confirmMatchResult(matchId) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be logged in to confirm result.');

  if (isCloud()) {
    // Elo is calculated and applied to both players inside the database
    const match = await runMatchRpc('rpc_confirm_match_result', { p_match_id: matchId }, matchId,
      'Could not confirm the result. Please try again.');
    try {
      await getCurrentProfile(true);
    } catch (e) {}
    return match;
  }

  await syncMatchToLocal(matchId);
  const local = getLocal(LOCAL_MATCHES_KEY);
  const match = local.find((m) => m.id === matchId);
  if (!match) throw new Error('Match not found.');

  // R4: Cannot confirm for a match they are not part of
  if (match.player1_id !== user.id && match.player2_id !== user.id) {
    throw new Error('Unauthorized: You are not a participant in this match.');
  }

  // R24: Double confirmation prevented
  if (match.result_status === 'confirmed' || match.status === 'completed') {
    throw new Error('Match result has already been confirmed.');
  }

  if (match.reported_by_id === user.id) {
    throw new Error('Opponent must confirm the result.');
  }

  if (match.result_status !== 'pending_confirmation' || !match.reported_winner_id) {
    throw new Error('No result has been reported for this match yet.');
  }

  const winnerIsP1 = match.reported_winner_id === match.player1_id;
  const currentSport = match.sport;

  // Live: the database is the ONLY Elo authority. The atomic RPC computes and
  // stores both ratings, rating history and both players' notifications.
  // Never compute Elo or write ratings from the browser here (doing both
  // applied the change twice).
  const live = getApiClient();
  if (live) {
    const { data: rpcRes, error: rpcErr } = await mutateWithTimeout({
      table: 'matches',
      mutationName: `rpc_confirm_match_result_${matchId}`,
      cacheKeyToInvalidate: 'matches:',
      mutateFn: (client) => client.rpc('rpc_confirm_match_result', { p_match_id: matchId })
    });
    if (rpcErr || !rpcRes?.success) {
      throw new Error(rpcErr?.message || 'Could not confirm the result. Please try again.');
    }
    const { data: fresh } = await queryWithRetry({
      table: 'matches',
      queryName: `confirmedMatch_${matchId}`,
      cacheKey: `match:${matchId}:confirmed`,
      maxRetries: 2,
      queryFn: (client) => client.from('matches').select('*').eq('id', matchId).maybeSingle()
    });
    Object.assign(match, fresh && fresh.id ? fresh : {
      result_status: 'confirmed',
      status: 'completed',
      confirmed_by_id: user.id,
      player1_rating_after: rpcRes.player1_rating,
      player2_rating_after: rpcRes.player2_rating,
      rating_delta: rpcRes.delta,
      completed_at: new Date().toISOString()
    });
    saveLocal(LOCAL_MATCHES_KEY, local);
    // Refresh my profile from the server; update only the LOCAL copy of the
    // opponent (applyConfirmedRating writes remotely only for the current user).
    const isP1 = match.player1_id === user.id;
    await applyConfirmedRating(isP1 ? match.player2_id : match.player1_id, currentSport, isP1 ? rpcRes.player2_rating : rpcRes.player1_rating);
    await getCurrentProfile(true);
    return match;
  }

  // Use BOTH players' real current ratings for this sport
  const p1Prof = getLocalProfileById(match.player1_id) || {};
  const p2Prof = getLocalProfileById(match.player2_id) || {};
  const r1 = Number(p1Prof.sports_ratings?.[currentSport]) || 1000;
  const r2 = Number(p2Prof.sports_ratings?.[currentSport]) || 1000;

  const eloResult = calculateEloChange(r1, r2, winnerIsP1);

  // Update match status to completed & confirmed
  match.result_status = 'confirmed';
  match.status = 'completed';
  match.confirmed_by_id = user.id;
  match.player1_rating_before = r1;
  match.player1_rating_after = eloResult.newRatingA;
  match.player2_rating_before = r2;
  match.player2_rating_after = eloResult.newRatingB;
  match.rating_delta = Math.abs(eloResult.deltaA);
  match.completed_at = new Date().toISOString();
  saveLocal(LOCAL_MATCHES_KEY, local);

  // Apply the new Elo to both players (equal and opposite deltas)
  await applyConfirmedRating(match.player1_id, currentSport, eloResult.newRatingA);
  await applyConfirmedRating(match.player2_id, currentSport, eloResult.newRatingB);

  // Update on the backend
  const sb = getApiClient();
  if (sb) {
    try {
      // 2.1 & 2.4: Atomic Server-Side Elo confirmation RPC
      const { data: rpcRes, error: rpcErr } = await mutateWithTimeout({
        table: 'matches',
        mutationName: `rpc_confirm_match_result_${matchId}`,
        cacheKeyToInvalidate: 'matches:',
        mutateFn: (client) => client.rpc('rpc_confirm_match_result', { p_match_id: matchId })
      });

      if (rpcErr || !rpcRes) {
        // Fallback update if RPC not deployed
        await mutateWithTimeout({
          table: 'matches',
          mutationName: `confirmMatchResult_${matchId}`,
          cacheKeyToInvalidate: `matches:`,
          mutateFn: (client) =>
            client
              .from('matches')
              .update({
                result_status: 'confirmed',
                status: 'completed',
                confirmed_by_id: user.id,
                player1_rating_before: r1,
                player1_rating_after: eloResult.newRatingA,
                player2_rating_before: r2,
                player2_rating_after: eloResult.newRatingB,
                rating_delta: Math.abs(eloResult.deltaA),
                completed_at: new Date().toISOString()
              })
              .eq('id', matchId)
        });
      }
    } catch (e) {
      console.warn('[APEX Matches] confirmMatchResult backend error:', e);
    }
  }

  // Send confirmation notification
  const opponentId = match.player1_id === user.id ? match.player2_id : match.player1_id;
  await createNotification({
    userId: opponentId,
    type: 'result_confirmed',
    title: 'Match Confirmed & Ratings Updated! 🎉',
    body: `Your ${currentSport} result was confirmed. New Elo ratings have been applied.`,
    data: { match_id: matchId }
  });

  return match;
}

/**
 * Dispute a reported result (opponent disagrees) -> result is cleared so the
 * players can agree in chat and report again.
 */
export async function disputeMatchResult(matchId) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be logged in to dispute a result.');

  if (isCloud()) {
    return runMatchRpc('rpc_dispute_match_result', { p_match_id: matchId }, matchId,
      'Could not dispute the result. Please try again.');
  }

  await syncMatchToLocal(matchId);
  const local = getLocal(LOCAL_MATCHES_KEY);
  const match = local.find((m) => m.id === matchId);
  if (!match) throw new Error('Match not found.');
  if (match.player1_id !== user.id && match.player2_id !== user.id) {
    throw new Error('Unauthorized: You are not a participant in this match.');
  }
  if (match.result_status !== 'pending_confirmation') {
    throw new Error('There is no pending result to dispute.');
  }
  if (match.reported_by_id === user.id) {
    throw new Error('You reported this result. Wait for your opponent to respond.');
  }

  const reporterId = match.reported_by_id;
  match.result_status = 'disputed';
  match.updated_at = new Date().toISOString();
  saveLocal(LOCAL_MATCHES_KEY, local);

  const sb = getApiClient();
  if (sb) {
    try {
      await mutateWithTimeout({
        table: 'matches',
        mutationName: `disputeMatchResult_${matchId}`,
        mutateFn: (client) =>
          client
            .from('matches')
            .update({ result_status: 'disputed', updated_at: new Date().toISOString() })
            .eq('id', matchId)
      });
    } catch (e) {
      console.warn('[APEX Matches] disputeMatchResult error:', e);
    }
  }

  await createNotification({
    userId: reporterId,
    type: 'result_disputed',
    title: 'Result disputed',
    body: 'Your opponent disagreed. APEX will review it; ratings stay unchanged until then.',
    data: { match_id: matchId }
  });

  return match;
}

/**
 * Cancel a pending match request (by requester)
 */
export async function cancelMatchRequest(requestId) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be signed in to cancel a request.');

  if (isCloud()) {
    try {
      await callRpcStrict('rpc_cancel_match_request', { p_request_id: requestId }, {
        fallback: 'Could not cancel the request. Please try again.'
      });
    } finally {
      clearMatchCaches();
      await syncRequestToLocal(requestId);
    }
    return getLocal(LOCAL_REQUESTS_KEY).find((r) => r.id === requestId) || { id: requestId, status: 'cancelled' };
  }

  await syncRequestToLocal(requestId);
  const localReqs = getLocal(LOCAL_REQUESTS_KEY);
  const req = localReqs.find((r) => r.id === requestId);
  if (!req) throw new Error('Request not found.');

  if (req.requester_id !== user.id) {
    throw new Error('Only the requester can cancel their request.');
  }

  if (req.status !== 'pending') {
    throw new Error('Cannot cancel a request that has already been resolved.');
  }

  req.status = 'cancelled';
  saveLocal(LOCAL_REQUESTS_KEY, localReqs);

  const sb = getApiClient();
  if (sb) {
    try {
      await mutateWithTimeout({
        table: 'requests',
        mutationName: `cancelMatchRequest_${requestId}`,
        cacheKeyToInvalidate: `requests:`,
        mutateFn: (client) =>
          client
            .from('requests')
            .update({ status: 'cancelled', updated_at: new Date().toISOString() })
            .eq('id', requestId)
      });
    } catch (e) {
      console.warn('[APEX Matches] cancelMatchRequest error:', e);
    }
  }

  return req;
}
