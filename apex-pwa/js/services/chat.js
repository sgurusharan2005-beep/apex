/**
 * APEX 1-to-1 Chat Service
 *
 * Cloud mode (Supabase):
 *  - Every message gets a client-generated UUID that the database keeps, so a
 *    retry after a network blip can never create a duplicate, and the same
 *    message arriving by Realtime and by a refresh is recognised as one.
 *  - A send either reaches the database or throws. Nothing is ever shown as
 *    sent unless the server stored it (this is what used to make messages
 *    appear and then vanish).
 *  - The database decides who may post (RLS: players of an ACTIVE match).
 *
 * Demo mode (no Supabase keys): messages live in localStorage and sync
 * between browser tabs, as before.
 */

import {
  queryWithRetry,
  mutateWithTimeout,
  subscribeToTable,
  getSupabase,
  clearMemoryCache,
  isRetryableDbError,
  isDuplicateKeyError,
  isAuthExpiredError,
  friendlyDbMessage
} from '../db.js';
import { getCurrentUser, isDemoMode } from '../auth.js';
import { getMatches, syncMatchToLocal } from './matches.js';
import { newMessageId } from './chat-store.js';

export { newMessageId };

const LOCAL_MESSAGES_KEY = 'apex_local_messages';
const MESSAGE_COLUMNS = 'id, match_id, sender_id, content, is_read, created_at';
const HISTORY_LIMIT = 200;
const SEND_ATTEMPTS = 3;
export const MAX_MESSAGE_LENGTH = 5000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Supabase is configured and the player is signed in for real. */
function isCloud() {
  return Boolean(getSupabase()) && !isDemoMode();
}

function getLocalMessages(matchId) {
  try {
    const raw = localStorage.getItem(`${LOCAL_MESSAGES_KEY}_${matchId}`);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function saveLocalMessages(matchId, msgs) {
  try {
    localStorage.setItem(`${LOCAL_MESSAGES_KEY}_${matchId}`, JSON.stringify(msgs));
  } catch (e) {}
}

function cleanMessage(content) {
  const clean = (content || '').trim();
  if (!clean) throw new Error('Cannot send an empty message.');
  if (clean.length > MAX_MESSAGE_LENGTH) {
    throw new Error(`Message is too long (maximum ${MAX_MESSAGE_LENGTH} characters).`);
  }
  return clean;
}

/** Demo mode only: participant check against the local match cache. */
async function getLocalMatchForUser(matchId, userId) {
  let localMatches = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
  let match = localMatches.find((m) => m.id === matchId);
  if (!match) {
    await syncMatchToLocal(matchId);
    localMatches = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
    match = localMatches.find((m) => m.id === matchId);
  }
  if (!match || (match.player1_id !== userId && match.player2_id !== userId)) {
    throw new Error('Unauthorized: You are not a participant in this match chat.');
  }
  return match;
}

/**
 * Latest messages for a match, oldest first.
 * Cloud mode throws when the server can't be reached, so the caller keeps
 * what it is already showing instead of replacing it with stale data.
 */
export async function getMatchMessages(matchId) {
  const user = await getCurrentUser();
  if (!user) return [];

  if (isCloud()) {
    const { data, error, fromCache } = await queryWithRetry({
      table: 'messages',
      queryName: `getMessages_${matchId}`,
      cacheKey: `messages:${matchId}`,
      maxRetries: 2,
      queryFn: (client) =>
        client
          .from('messages')
          .select(MESSAGE_COLUMNS)
          .eq('match_id', matchId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(HISTORY_LIMIT)
    });
    if (error && !fromCache) {
      throw new Error(friendlyDbMessage(error, "Couldn't load messages. Check your connection."));
    }
    return Array.isArray(data) ? data.slice().reverse() : [];
  }

  await getLocalMatchForUser(matchId, user.id);
  return getLocalMessages(matchId);
}

async function insertMessageOnce(row) {
  return mutateWithTimeout({
    table: 'messages',
    mutationName: `sendChatMessage_${row.match_id}`,
    timeoutMs: 10000,
    mutateFn: (client) => client.from('messages').insert(row).select(MESSAGE_COLUMNS).single()
  });
}

async function fetchMessageById(id) {
  const sb = getSupabase();
  if (!sb) return null;
  try {
    const { data } = await sb.from('messages').select(MESSAGE_COLUMNS).eq('id', id).maybeSingle();
    return data || null;
  } catch (e) {
    return null;
  }
}

/**
 * Send a message. Resolves with the stored message, or throws a
 * player-friendly Error. Pass `options.id` to retry a failed message: the
 * same id can be sent any number of times and is stored at most once.
 */
export async function sendChatMessage(matchId, content, options = {}) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Please sign in to send messages.');
  const cleanContent = cleanMessage(content);
  const id = options.id || newMessageId();

  if (isCloud()) {
    const row = { id, match_id: matchId, sender_id: user.id, content: cleanContent };
    let lastError = null;
    for (let attempt = 1; attempt <= SEND_ATTEMPTS; attempt++) {
      const { data, error } = await insertMessageOnce(row);
      if (!error && data) {
        clearMemoryCache(`messages:${matchId}`);
        return data;
      }
      // An earlier attempt reached the server after all: that is a success
      if (isDuplicateKeyError(error)) {
        const stored = await fetchMessageById(id);
        clearMemoryCache(`messages:${matchId}`);
        return stored || { ...row, is_read: false, created_at: new Date().toISOString() };
      }
      lastError = error;
      if (isAuthExpiredError(error)) {
        try {
          await getSupabase().auth.refreshSession();
        } catch (e) {}
      } else if (!isRetryableDbError(error)) {
        break;
      }
      if (attempt < SEND_ATTEMPTS) await sleep(600 * attempt);
    }
    throw new Error(
      friendlyDbMessage(lastError, 'Message not sent. Tap to retry.', 'This match is no longer active, so new messages can’t be sent.')
    );
  }

  // ----- Demo mode: local only -----
  const match = await getLocalMatchForUser(matchId, user.id);
  if (match.status === 'completed' || match.status === 'cancelled') {
    throw new Error('This match has concluded. Chat is in read-only archive mode.');
  }
  const local = getLocalMessages(matchId);
  const tenSecAgo = Date.now() - 10000;
  if (local.filter((m) => m.sender_id === user.id && Date.parse(m.created_at) > tenSecAgo).length >= 20) {
    throw new Error('You are sending messages too fast. Wait a few seconds and try again.');
  }
  const existing = local.find((m) => m.id === id);
  if (existing) return existing;
  const msgRecord = {
    id,
    match_id: matchId,
    sender_id: user.id,
    content: cleanContent,
    is_read: false,
    created_at: options.createdAt || new Date().toISOString()
  };
  local.push(msgRecord);
  saveLocalMessages(matchId, local);
  clearMemoryCache('messages:');
  return msgRecord;
}

/**
 * Mark the opponent's messages in a match as read (clears unread badges).
 * Returns true when the server (or demo store) accepted it.
 */
export async function markMatchMessagesRead(matchId) {
  const user = await getCurrentUser();
  if (!user) return false;

  if (isCloud()) {
    const { error } = await mutateWithTimeout({
      table: 'messages',
      mutationName: `markRead_${matchId}`,
      mutateFn: (client) => client.rpc('rpc_mark_messages_read', { p_match_id: matchId })
    });
    if (!error) clearMemoryCache('messages:');
    return !error;
  }

  const local = getLocalMessages(matchId);
  let changed = false;
  local.forEach((m) => {
    if (m.sender_id !== user.id && !m.is_read) {
      m.is_read = true;
      changed = true;
    }
  });
  if (changed) saveLocalMessages(matchId, local);
  return true;
}

/**
 * Total unread chat messages across all of the user's matches
 */
export async function getUnreadMessageCount() {
  const convos = await getConversations();
  return convos.reduce((sum, c) => sum + (c.unreadCount || 0), 0);
}

/**
 * Live messages for one match. `onMessage(msg, eventType)` receives every
 * INSERT and UPDATE (read receipts); `onMessage(null)` after a reconnect,
 * so the caller can re-fetch anything it missed.
 */
export function subscribeToMatchMessages(matchId, onMessage) {
  return subscribeToTable({
    table: 'messages',
    filter: `match_id=eq.${matchId}`,
    onEvent: (payload) => {
      if (payload.eventType !== 'INSERT' && payload.eventType !== 'UPDATE') return;
      const msg = payload.new;
      if (!msg || !msg.id) return;
      clearMemoryCache('messages:');
      if (typeof onMessage === 'function') onMessage(msg, payload.eventType);
    },
    onReconnect: () => {
      clearMemoryCache('messages:');
      if (typeof onMessage === 'function') onMessage(null);
    }
  });
}

/**
 * Get all conversations for Chat tab (one batch query, no N+1)
 */
export async function getConversations() {
  const matches = await getMatches({ status: 'all' });
  if (!matches || matches.length === 0) return [];

  const user = await getCurrentUser();
  const currentUserId = user?.id;
  const matchIds = matches.map((m) => m.id);

  const messagesByMatch = new Map();
  matchIds.forEach((id) => messagesByMatch.set(id, []));

  let loadedFromServer = false;
  if (isCloud()) {
    try {
      const { data, error, fromCache } = await queryWithRetry({
        table: 'messages',
        queryName: 'getConversationsMessagesBatch',
        cacheKey: `messages:batch:${matchIds.slice().sort().join(',')}`,
        maxRetries: 2,
        queryFn: (client) =>
          client
            .from('messages')
            .select(MESSAGE_COLUMNS)
            .in('match_id', matchIds)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(1000)
      });
      if (Array.isArray(data) && (!error || fromCache)) {
        data.slice().reverse().forEach((msg) => {
          const list = messagesByMatch.get(msg.match_id);
          if (list) list.push(msg);
        });
        loadedFromServer = true;
      }
    } catch (e) {
      console.warn('[APEX Chat] Batch conversations messages fetch error:', e);
    }
  }

  if (!loadedFromServer) {
    matchIds.forEach((id) => messagesByMatch.set(id, getLocalMessages(id)));
  }

  const conversations = matches.map((m) => {
    const msgs = messagesByMatch.get(m.id) || [];
    const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
    return {
      match: m,
      lastMessage: lastMsg ? lastMsg.content : 'Chat unlocked. Agree venue and time!',
      lastTime: lastMsg ? lastMsg.created_at : m.created_at,
      unreadCount: msgs.filter((msg) => !msg.is_read && msg.sender_id !== currentUserId).length
    };
  });

  return conversations.sort((a, b) => new Date(b.lastTime) - new Date(a.lastTime));
}
