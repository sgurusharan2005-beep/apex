/**
 * APEX chat message store
 *
 * One list per open chat that merges three sources without ever losing a
 * message:
 *   - history fetched from the server (polling / reconnect)
 *   - live Realtime INSERT / UPDATE events
 *   - messages this device is still sending (or failed to send)
 *
 * Every message carries a client-generated id that the server keeps, so the
 * same message arriving from several sources collapses into one entry.
 * Server fetches only ever ADD or UPDATE entries; they never remove a
 * message that is still sending or failed, which is what used to make
 * messages vanish.
 */

export const MESSAGE_STATUS = Object.freeze({
  SENT: 'sent',
  SENDING: 'sending',
  FAILED: 'failed'
});

function timeOf(msg) {
  const t = Date.parse(msg?.created_at);
  return Number.isFinite(t) ? t : 0;
}

export function compareMessages(a, b) {
  const aSent = a._status === MESSAGE_STATUS.SENT;
  const bSent = b._status === MESSAGE_STATUS.SENT;
  // Delivered messages first, in server order; unsent ones stay at the bottom
  if (aSent !== bSent) return aSent ? -1 : 1;
  const dt = timeOf(a) - timeOf(b);
  if (dt !== 0) return dt;
  return String(a.id).localeCompare(String(b.id));
}

export function createMessageStore() {
  const byId = new Map();

  function upsertServer(msg) {
    if (!msg || !msg.id) return false;
    const prev = byId.get(msg.id);
    const next = { ...(prev || {}), ...msg, _status: MESSAGE_STATUS.SENT, _error: null };
    const changed =
      !prev ||
      prev._status !== MESSAGE_STATUS.SENT ||
      prev.content !== next.content ||
      prev.is_read !== next.is_read ||
      prev.created_at !== next.created_at;
    byId.set(msg.id, next);
    return changed;
  }

  return {
    /** Add or update messages confirmed by the server. Returns true if anything changed. */
    mergeServer(list) {
      let changed = false;
      (Array.isArray(list) ? list : [list]).forEach((m) => {
        if (upsertServer(m)) changed = true;
      });
      return changed;
    },

    /** A message this device is about to send. */
    addPending(msg) {
      const prev = byId.get(msg.id);
      if (prev && prev._status === MESSAGE_STATUS.SENT) return;
      byId.set(msg.id, { ...(prev || {}), ...msg, _status: MESSAGE_STATUS.SENDING, _error: null });
    },

    markSending(id) {
      const prev = byId.get(id);
      if (prev && prev._status !== MESSAGE_STATUS.SENT) {
        byId.set(id, { ...prev, _status: MESSAGE_STATUS.SENDING, _error: null });
      }
    },

    markFailed(id, errorMessage) {
      const prev = byId.get(id);
      if (prev && prev._status !== MESSAGE_STATUS.SENT) {
        byId.set(id, { ...prev, _status: MESSAGE_STATUS.FAILED, _error: errorMessage || 'Not sent' });
      }
    },

    /** Mark the other player's messages as read locally (after the server call). */
    markReadFrom(senderNot) {
      byId.forEach((m, id) => {
        if (m.sender_id !== senderNot && m._status === MESSAGE_STATUS.SENT && !m.is_read) {
          byId.set(id, { ...m, is_read: true });
        }
      });
    },

    hasUnreadFrom(myId) {
      for (const m of byId.values()) {
        if (m.sender_id !== myId && m._status === MESSAGE_STATUS.SENT && !m.is_read) return true;
      }
      return false;
    },

    get(id) {
      return byId.get(id) || null;
    },

    list() {
      return [...byId.values()].sort(compareMessages);
    },

    get size() {
      return byId.size;
    }
  };
}

/** RFC 4122 v4 id, generated on the device so retries are idempotent. */
export function newMessageId() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
