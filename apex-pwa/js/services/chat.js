/**
 * APEX 1-to-1 Chat Service
 * 
 * - Real-time messaging using Supabase Realtime
 * - Timestamps, message history & unread counter
 * - In-memory and local cache fallback
 */

import { queryWithRetry, mutateWithTimeout, subscribeToTable, getSupabase, clearMemoryCache } from '../db.js';
import { getCurrentUser } from '../auth.js';
import { getMatches, syncMatchToLocal } from './matches.js';

const LOCAL_MESSAGES_KEY = 'apex_local_messages';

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

/**
 * Get messages for a match
 */
export async function getMatchMessages(matchId) {
  const user = await getCurrentUser();
  if (!user) return [];

  // R20: Check participant authorization (use local match cache first to avoid blocking every fetch)
  let localMatches = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
  let match = localMatches.find((m) => m.id === matchId);
  if (!match) {
    await syncMatchToLocal(matchId);
    localMatches = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
    match = localMatches.find((m) => m.id === matchId);
  }
  if (!match || (match.player1_id !== user.id && match.player2_id !== user.id)) {
    throw new Error('Unauthorized: You are not a participant in this match chat.');
  }

  const sb = getSupabase();
  if (sb) {
    const { data } = await queryWithRetry({
      table: 'messages',
      queryName: `getMessages_${matchId}`,
      cacheKey: `messages:${matchId}`,
      ttlMs: 2000,
      queryFn: async (client) => {
        return client
          .from('messages')
          .select('id, match_id, sender_id, content, is_read, created_at')
          .eq('match_id', matchId)
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .limit(100);
      }
    });

    if (Array.isArray(data)) {
      saveLocalMessages(matchId, data);
      return data;
    }
  }

  return getLocalMessages(matchId);
}

/**
 * Send a new chat message
 */
export async function sendChatMessage(matchId, content, options = {}) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be signed in to send messages.');

  // J8 & W1: Cannot send empty or whitespace-only messages
  const cleanContent = (content || '').trim();
  if (!cleanContent) {
    throw new Error('Cannot send an empty message.');
  }
  if (cleanContent.length > 5000) {
    throw new Error('Message is too long (maximum 5000 characters).');
  }

  // R20: Match participant check (skip extra network trip if match is already synced locally)
  let localMatches = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
  let match = localMatches.find((m) => m.id === matchId);
  if (!match) {
    await syncMatchToLocal(matchId);
    localMatches = JSON.parse(localStorage.getItem('apex_local_matches') || '[]');
    match = localMatches.find((m) => m.id === matchId);
  }
  if (!match || (match.player1_id !== user.id && match.player2_id !== user.id)) {
    throw new Error('Unauthorized: You are not a participant in this match chat.');
  }
  // R21: Read-only mode after match concludes
  if (match.status === 'completed' || match.status === 'cancelled') {
    throw new Error('This match has concluded. Chat is in read-only archive mode.');
  }

  const local = getLocalMessages(matchId);

  // R27: Spam throttling: max 20 messages per 10 seconds
  const tenSecAgo = Date.now() - 10000;
  const recentMsgs = local.filter(
    (m) => m.sender_id === user.id && new Date(m.created_at).getTime() > tenSecAgo
  );
  if (recentMsgs.length >= 20) {
    throw new Error('Message rate limit exceeded. Please wait a few seconds.');
  }

  const msgRecord = {
    id: `msg-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    match_id: matchId,
    sender_id: user.id, // R22: Authenticated sender id cannot be spoofed
    content: cleanContent,
    is_read: false,
    created_at: options.createdAt || new Date().toISOString()
  };

  const sb = getSupabase();
  if (sb) {
    try {
      const { data, error } = await mutateWithTimeout({
        table: 'messages',
        mutationName: `sendChatMessage_${matchId}`,
        cacheKeyToInvalidate: `messages:${matchId}`,
        mutateFn: (client) =>
          client
            .from('messages')
            .insert({
              match_id: matchId,
              sender_id: user.id,
              content: cleanContent,
              is_read: false
            })
            .select('id, match_id, sender_id, content, is_read, created_at')
            .single()
      });

      if (error) throw error;
      if (data) msgRecord.id = data.id;
    } catch (e) {
      console.warn('[APEX Chat] Remote message send error, saving locally:', e);
    }
  }

  const updatedLocal = getLocalMessages(matchId);
  updatedLocal.push(msgRecord);
  saveLocalMessages(matchId, updatedLocal);
  clearMemoryCache('messages:');

  return msgRecord;
}

/**
 * Mark the opponent's messages in a match as read (clears unread badges)
 */
export async function markMatchMessagesRead(matchId) {
  const user = await getCurrentUser();
  if (!user) return;
  const local = getLocalMessages(matchId);
  let changed = false;
  local.forEach((m) => {
    if (m.sender_id !== user.id && !m.is_read) {
      m.is_read = true;
      changed = true;
    }
  });
  if (changed) saveLocalMessages(matchId, local);

  const sb = getSupabase();
  if (sb && changed) {
    try {
      await mutateWithTimeout({
        table: 'messages',
        mutationName: `markRead_${matchId}`,
        mutateFn: (client) =>
          client.from('messages').update({ is_read: true }).eq('match_id', matchId).neq('sender_id', user.id)
      });
    } catch (e) {}
  }
}

/**
 * Total unread chat messages across all of the user's matches
 */
export async function getUnreadMessageCount() {
  const convos = await getConversations();
  return convos.reduce((sum, c) => sum + (c.unreadCount || 0), 0);
}

/**
 * Subscribe to realtime messages for a match
 */
export function subscribeToMatchMessages(matchId, onMessage) {
  return subscribeToTable({
    table: 'messages',
    filter: `match_id=eq.${matchId}`,
    onEvent: (payload) => {
      if (payload.eventType === 'INSERT') {
        const msg = payload.new;
        clearMemoryCache('messages:');
        const local = getLocalMessages(matchId);
        if (!local.some((m) => m.id === msg.id)) {
          local.push(msg);
          saveLocalMessages(matchId, local);
        }
        if (typeof onMessage === 'function') {
          onMessage(msg);
        }
      }
    },
    onReconnect: () => {
      clearMemoryCache('messages:');
      if (typeof onMessage === 'function') onMessage(null);
    }
  });
}

/**
 * Get all conversations for Chat tab (Batch-optimized: eliminates N+1 queries)
 */
export async function getConversations() {
  const matches = await getMatches({ status: 'all' });
  if (!matches || matches.length === 0) return [];

  const user = await getCurrentUser();
  const currentUserId = user?.id;
  const matchIds = matches.map((m) => m.id);

  // Group messages map
  const messagesByMatch = new Map();
  matchIds.forEach((id) => messagesByMatch.set(id, []));

  // Populate from local storage first for instant rendering
  matchIds.forEach((id) => {
    const local = getLocalMessages(id);
    if (local && local.length > 0) {
      messagesByMatch.set(id, local);
    }
  });

  const sb = getSupabase();
  if (sb && matchIds.length > 0) {
    try {
      const { data } = await queryWithRetry({
        table: 'messages',
        queryName: 'getConversationsMessagesBatch',
        cacheKey: `messages:batch:${matchIds.slice().sort().join(',')}`,
        ttlMs: 2000,
        queryFn: async (client) => {
          return client
            .from('messages')
            .select('id, match_id, sender_id, content, is_read, created_at')
            .in('match_id', matchIds)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true });
        }
      });

      if (Array.isArray(data)) {
        data.forEach((msg) => {
          const list = messagesByMatch.get(msg.match_id) || [];
          if (!list.some((existing) => existing.id === msg.id)) {
            list.push(msg);
          }
          messagesByMatch.set(msg.match_id, list);
        });

        // Persist batch to local cache
        messagesByMatch.forEach((msgs, mId) => {
          if (msgs.length > 0) saveLocalMessages(mId, msgs);
        });
      }
    } catch (e) {
      console.warn('[APEX Chat] Batch conversations messages fetch error:', e);
    }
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
