/**
 * Who is "Active now" (pure logic, no imports; services/presence.js drives it).
 *
 * Cloud: one Supabase presence channel per active match, so only the two
 * players of a match learn about each other.
 * Demo:  a heartbeat per player in localStorage, shared between tabs.
 */
export const ACTIVE_WINDOW_MS = 25000;
export const LOCAL_PRESENCE_KEY = 'apex_presence';

export function createLocalPresence(storage, now = Date.now) {
  const read = () => {
    try {
      return JSON.parse(storage.getItem(LOCAL_PRESENCE_KEY)) || {};
    } catch (e) {
      return {};
    }
  };
  const write = (seen) => storage.setItem(LOCAL_PRESENCE_KEY, JSON.stringify(seen));

  return {
    announce(userId) {
      write({ ...read(), [userId]: now() });
    },
    leave(userId) {
      const seen = read();
      delete seen[userId];
      write(seen);
    },
    isActive(userId) {
      const at = read()[userId];
      return Boolean(at) && now() - at < ACTIVE_WINDOW_MS;
    }
  };
}

export function createCloudPresence(sb, userId, onChange) {
  const channels = new Map(); // matchId -> { channel, joined }
  let visible = true;

  function join(matchId) {
    const channel = sb.channel(`presence:match:${matchId}`, { config: { presence: { key: userId } } });
    const entry = { channel, joined: false };
    channels.set(matchId, entry);
    channel
      .on('presence', { event: 'sync' }, () => onChange())
      .subscribe((status) => {
        entry.joined = status === 'SUBSCRIBED';
        if (entry.joined && visible) channel.track({});
      });
  }

  function drop(matchId) {
    sb.removeChannel(channels.get(matchId).channel);
    channels.delete(matchId);
  }

  return {
    watch(matchIds) {
      [...channels.keys()].filter((id) => !matchIds.includes(id)).forEach(drop);
      matchIds.filter((id) => !channels.has(id)).forEach(join);
      onChange();
    },
    setVisible(next) {
      visible = next;
      channels.forEach(({ channel, joined }) => {
        if (!joined) return;
        if (visible) channel.track({});
        else channel.untrack();
      });
    },
    isActive(otherId) {
      return [...channels.values()].some(({ channel }) => Boolean(channel.presenceState()[otherId]));
    },
    stop() {
      [...channels.keys()].forEach(drop);
    }
  };
}
