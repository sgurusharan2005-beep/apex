/**
 * APEX "Active now" dot: shown to your opponent in an active match while you
 * have the app open and on screen.
 */
import { getSupabase } from '../db.js';
import { getCurrentUser, isDemoMode, onAuthStateChange } from '../auth.js';
import { getMatches } from './matches.js';
import { esc } from '../components.js';
import { createLocalPresence, createCloudPresence, LOCAL_PRESENCE_KEY } from '../presence-core.js';

const BEAT_MS = 10000;

let userId = null;
let cloud = null;
let local = null;

const onScreen = () => document.visibilityState === 'visible';

/** Wrap an avatar so a green dot can appear on it. */
export function withPresenceDot(avatarHtml, otherId) {
  return `<span class="presence-wrap" data-presence-user="${esc(otherId)}">${avatarHtml}<span class="presence-dot" role="img" aria-label="Active now"></span></span>`;
}

/** Show or hide every dot on screen; call after rendering one. */
export function paintPresence() {
  const source = cloud || local;
  document.querySelectorAll('[data-presence-user]').forEach((el) => {
    const id = el.getAttribute('data-presence-user');
    el.classList.toggle('is-active', Boolean(source) && source.isActive(id));
  });
}

/**
 * The APEX API's live updates carry row changes only, not presence. Until it
 * does, cloud mode shows no dot instead of calling methods that don't exist.
 */
function supportsPresence(sb) {
  const probe = sb.channel('presence:probe');
  return typeof probe.track === 'function' && typeof probe.presenceState === 'function';
}

async function sync() {
  const user = await getCurrentUser();
  const sb = getSupabase();

  if (userId && userId !== user?.id) {
    cloud?.stop();
    local?.leave(userId);
    cloud = null;
    local = null;
  }
  userId = user?.id || null;
  if (!userId) return paintPresence();

  if (sb && !isDemoMode()) {
    if (!supportsPresence(sb)) return paintPresence();
    cloud = cloud || createCloudPresence(sb, userId, paintPresence);
    cloud.setVisible(onScreen());
    try {
      const matches = await getMatches({ status: 'active' });
      cloud?.watch(matches.map((m) => m.id));
    } catch (e) {}
  } else {
    local = local || createLocalPresence(localStorage);
    if (onScreen()) local.announce(userId);
  }
  paintPresence();
}

export function initPresence() {
  onAuthStateChange(() => sync());
  document.addEventListener('visibilitychange', () => {
    if (!onScreen()) {
      cloud?.setVisible(false);
      if (userId) local?.leave(userId);
    } else {
      sync();
    }
  });
  window.addEventListener('pagehide', () => {
    if (userId) local?.leave(userId);
  });
  window.addEventListener('storage', (e) => {
    if (e.key === LOCAL_PRESENCE_KEY) paintPresence();
  });
  setInterval(sync, BEAT_MS);
  sync();
}
