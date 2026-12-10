/**
 * APEX Matches View
 * 
 * - Segmented tabs:
 *   1. Active: current active 1v1 matches with Chat & Match Hub link
 *   2. Requests: Incoming requests (Accept/Decline) & Sent requests
 *   3. Past: Completed games with confirmed Elo rating changes
 */

import { icons } from '../icons.js';
import { esc, renderAvatar, renderCheckMark, renderEmptyState, renderErrorState, renderSkeletonList, formatDateLabel, formatSlotLabel } from '../components.js';
import { subscribeToTable, clearMemoryCache } from '../db.js';
import { getCurrentUser } from '../auth.js';
import { showLoginSheet } from '../auth/login-sheet.js';
import { getMatches, getRequestsInbox, respondToRequest, cancelMatchRequest } from '../services/matches.js';
import { showToast, showNotificationToast } from '../services/notifications.js';
import { refreshBadges } from './notifications-panel.js';
import { celebrateMatch } from './match-celebration.js';

let activeMatchesCleanup = null;

export async function renderMatchesView(container) {
  if (typeof activeMatchesCleanup === 'function') {
    activeMatchesCleanup();
    activeMatchesCleanup = null;
  }
  const user = await getCurrentUser();
  // Navigated away while loading: don't paint over the next page
  if (!/^#\/matches/.test(window.location.hash)) return;

  if (!user) {
    container.innerHTML = `
      <section style="margin-top: var(--space-md);">
        <div class="section-header" style="margin-top: 0;">
          <div>
            <span class="label-upper">1v1 Matches</span>
            <h2 style="font-size: 1.35rem;">Your Games</h2>
          </div>
        </div>

        <div class="card" style="text-align: center; padding: 32px 16px;">
          ${renderAvatar({ name: 'Guest', size: 52 })}
          <h3 style="margin-top: 12px; font-size: 1.15rem;">Sign in to view matches</h3>
          <p class="text-muted" style="font-size: 0.85rem; margin: 6px 0 16px;">
            Sign in with phone OTP to challenge opponents, accept match requests, and track your Elo rating.
          </p>
          <button id="btn-matches-login" class="btn-pill btn-sm">
            <span>Sign in with Phone</span>
            ${icons.chevronRight}
          </button>
        </div>
      </section>
    `;

    container.querySelector('#btn-matches-login')?.addEventListener('click', () => {
      showLoginSheet({
        pendingActionDesc: 'manage your games',
        onComplete: () => renderMatchesView(container)
      });
    });
    return;
  }

  // Active tab in matches view: 'active' | 'requests' | 'past'
  const hashQuery = new URLSearchParams(window.location.hash.split('?')[1] || '');
  let currentTab = ['active', 'requests', 'past'].includes(hashQuery.get('tab')) ? hashQuery.get('tab') : 'active';

  container.innerHTML = `
    <section style="margin-top: var(--space-md);">
      <div class="section-header" style="margin-top: 0;">
        <div>
          <span class="label-upper">1v1 Matching</span>
          <h2 style="font-size: 1.35rem;">Your Matches</h2>
        </div>
      </div>

      <!-- Segmented Navigation Tabs -->
      <div class="matches-tabs-bar" style="display: flex; gap: 8px; margin-bottom: var(--space-md); border-bottom: 2px solid var(--outline-subtle); padding-bottom: 8px;">
        ${['active', 'requests', 'past'].map((t) => `
          <button class="btn-pill btn-sm match-tab-btn ${currentTab === t ? 'active' : 'btn-outline'}" data-tab="${t}" role="tab" aria-selected="${currentTab === t}" style="padding: 6px 14px;">
            <span>${t === 'active' ? 'Active' : t === 'requests' ? 'Requests' : 'Past'}</span>
            ${t === 'requests' ? `<span id="requests-badge" class="badge-mini" style="display: none;">0</span>` : ''}
          </button>
        `).join('')}
      </div>

      <!-- Tab Content Mount -->
      <div id="matches-tab-mount">
        ${renderSkeletonList(3, 'card')}
      </div>
    </section>
  `;

  const mountEl = container.querySelector('#matches-tab-mount');
  const tabButtons = container.querySelectorAll('.match-tab-btn');
  const requestsBadge = container.querySelector('#requests-badge');

  async function syncRequestsBadge() {
    try {
      const { incoming } = await getRequestsInbox();
      const pendingCount = incoming.filter((r) => r.status === 'pending').length;
      if (requestsBadge) {
        requestsBadge.textContent = String(pendingCount);
        requestsBadge.style.display = pendingCount > 0 ? 'inline-flex' : 'none';
      }
    } catch (e) {}
  }

  // Load badge count for requests
  syncRequestsBadge();

  // Live Realtime updates for requests and matches while #/matches is open
  const unsubReqPoster = subscribeToTable({
    table: 'requests',
    filter: `poster_id=eq.${user.id}`,
    onEvent: () => {
      clearMemoryCache('requests:');
      syncRequestsBadge();
      if (currentTab === 'requests') scheduleSilentRefresh();
      refreshBadges();
    }
  });
  const unsubReqRequester = subscribeToTable({
    table: 'requests',
    filter: `requester_id=eq.${user.id}`,
    onEvent: () => {
      clearMemoryCache('requests:');
      clearMemoryCache('matches:');
      syncRequestsBadge();
      scheduleSilentRefresh();
      refreshBadges();
    }
  });
  const unsubMatchesP1 = subscribeToTable({
    table: 'matches',
    filter: `player1_id=eq.${user.id}`,
    onEvent: () => {
      clearMemoryCache('matches:');
      scheduleSilentRefresh();
      refreshBadges();
    }
  });
  const unsubMatchesP2 = subscribeToTable({
    table: 'matches',
    filter: `player2_id=eq.${user.id}`,
    onEvent: () => {
      clearMemoryCache('matches:');
      scheduleSilentRefresh();
      refreshBadges();
    }
  });

  // A new notification (request, acceptance, result…) refreshes the lists in place
  const onLiveRefresh = () => {
    clearMemoryCache('requests:');
    clearMemoryCache('matches:');
    syncRequestsBadge();
    scheduleSilentRefresh();
  };
  window.addEventListener('apex:live-refresh', onLiveRefresh);

  const onLeaveMatches = () => {
    const base = window.location.hash.replace('#/', '').split('?')[0];
    if (base !== 'matches' && typeof activeMatchesCleanup === 'function') {
      activeMatchesCleanup();
      activeMatchesCleanup = null;
    }
  };
  activeMatchesCleanup = () => {
    window.removeEventListener('hashchange', onLeaveMatches);
    window.removeEventListener('apex:live-refresh', onLiveRefresh);
    clearTimeout(silentTimer);
    unsubReqPoster();
    unsubReqRequester();
    unsubMatchesP1();
    unsubMatchesP2();
  };
  window.addEventListener('hashchange', onLeaveMatches);

  // Switch tabs
  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      tabButtons.forEach((b) => {
        b.classList.remove('active');
        b.classList.add('btn-outline');
        b.setAttribute('aria-selected', 'false');
      });
      btn.classList.add('active');
      btn.classList.remove('btn-outline');
      btn.setAttribute('aria-selected', 'true');

      currentTab = btn.getAttribute('data-tab');
      renderActiveTab();
    });
  });

  let activeTabRequestId = 0;
  let lastRenderedTab = null;
  let silentTimer = null;
  function scheduleSilentRefresh() {
    clearTimeout(silentTimer);
    silentTimer = setTimeout(() => renderActiveTab({ silent: true }), 300);
  }

  async function renderActiveTab({ silent = false } = {}) {
    // A live update while the player is mid-action waits for that action to finish
    if (silent && mountEl.querySelector('button:disabled')) {
      setTimeout(() => renderActiveTab({ silent: true }), 600);
      return;
    }
    const thisReqId = ++activeTabRequestId;
    if (!silent || lastRenderedTab !== currentTab) mountEl.innerHTML = renderSkeletonList(2, 'card');

    try {
      if (currentTab === 'active') {
        const matches = await getMatches({ status: 'active' });
        if (thisReqId !== activeTabRequestId) return;
        renderActiveMatches(mountEl, matches);
      } else if (currentTab === 'requests') {
        const [inbox, matches] = await Promise.all([getRequestsInbox(), getMatches({ status: 'all' })]);
        if (thisReqId !== activeTabRequestId) return;
        renderRequestsInbox(mountEl, () => renderActiveTab({ silent: true }), inbox, matches);
      } else if (currentTab === 'past') {
        const matches = await getMatches({ status: 'completed' });
        if (thisReqId !== activeTabRequestId) return;
        renderPastMatches(mountEl, matches);
      }
      lastRenderedTab = currentTab;
    } catch (err) {
      if (thisReqId !== activeTabRequestId) return;
      if (silent && lastRenderedTab === currentTab) return; // keep what is on screen
      mountEl.innerHTML = renderErrorState({
        message: 'Failed to load matches. Please check your connection.',
        onRetryId: 'btn-retry-tab'
      });
      mountEl.querySelector('#btn-retry-tab')?.addEventListener('click', () => renderActiveTab());
    }
  }

  renderActiveTab();
}

/**
 * Render Active ongoing matches
 */
async function renderActiveMatches(mount, preloadedMatches = null) {
  const matches = preloadedMatches || await getMatches({ status: 'active' });

  if (!matches || matches.length === 0) {
    mount.innerHTML = renderEmptyState({
      title: 'No active games right now',
      message: 'Browse open sport posts or post your own game to find an opponent.',
      actionLabel: 'Browse sports',
      actionId: 'btn-active-browse',
      icon: icons.matches
    });
    mount.querySelector('#btn-active-browse')?.addEventListener('click', () => {
      window.location.hash = '#/';
    });
    return;
  }

  mount.innerHTML = `
    <div style="display: flex; flex-direction: column; gap: var(--space-sm);">
      ${matches.map((m) => `
        <div class="card" style="padding: 14px;">
          <div style="display: flex; align-items: center; justify-content: space-between;">
            <div style="display: flex; align-items: center; gap: 10px;">
              ${renderAvatar({ name: m.opponent_name, photoUrl: m.opponent_photo, size: 44 })}
              <div>
                <strong style="font-size: 0.95rem;">${esc(m.opponent_name)}</strong>
                <div style="font-size: 0.75rem; color: var(--muted); text-transform: capitalize;">
                  1v1 ${esc(m.sport)} · Opponent Rating ${m.opponent_rating}
                </div>
              </div>
            </div>
            <span class="skill-badge intermediate">${m.result_status === 'pending_confirmation' ? 'RESULT PENDING' : m.result_status === 'disputed' ? 'UNDER REVIEW' : 'ACTIVE'}</span>
          </div>

          <div class="match-meta-row">
            <span>${icons.pin} ${esc(m.venue)}</span>
            <span>${icons.clock} ${esc(formatDateLabel(m.scheduled_date))} · ${esc(formatSlotLabel(m.time_slot))}</span>
          </div>
          ${m.result_status === 'pending_confirmation' ? `
            <div class="match-status-note">${m.reported_by_id === m.opponent_id ? 'Your opponent reported a result. Confirm it in the hub.' : 'Result reported. Waiting for your opponent to confirm.'}</div>
          ` : ''}

          <a href="#/chat/${esc(m.id)}" class="btn-pill btn-block btn-sm">
            <span>Chat & Match Hub</span>
            ${icons.chevronRight}
          </a>
        </div>
      `).join('')}
    </div>
  `;
}

/**
 * Render Requests Inbox: both sides of matchmaking on one screen
 *
 *   REQUESTS TO YOUR GAMES  (you posted the game)
 *     - waiting for you  -> Accept / Decline
 *     - recent decisions -> Accepted (Open chat) / Declined / Cancelled by player
 *
 *   REQUESTS YOU SENT       (you asked to play)
 *     - waiting          -> "Waiting for <poster>" + Cancel
 *     - accepted         -> "Match on!" + Open chat
 *     - declined / cancelled / expired (muted)
 */
const REQ_STATUS_LABEL = {
  pending: 'WAITING',
  accepted: 'ACCEPTED',
  declined: 'DECLINED',
  cancelled: 'CANCELLED',
  expired: 'EXPIRED'
};

function byNewest(a, b) {
  return new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at);
}

function gameLine(req) {
  const parts = [`1v1 ${req.sport}`, req.place, req.scheduled_date ? formatDateLabel(req.scheduled_date) : null, req.time_slot ? formatSlotLabel(req.time_slot) : null];
  return parts.filter(Boolean).map((p) => esc(p)).join(' · ');
}

function findMatchFor(req, matches, otherPlayerId) {
  return (matches || []).find((m) => m.post_id === req.post_id && m.opponent_id === otherPlayerId) ||
    (matches || []).find((m) => m.post_id === req.post_id) || null;
}

async function renderRequestsInbox(mount, reload, preloadedInbox = null, matches = []) {
  const { incoming, sent } = preloadedInbox || await getRequestsInbox();

  const waitingForMe = incoming.filter((r) => r.status === 'pending').sort(byNewest);
  const decidedIncoming = incoming.filter((r) => r.status !== 'pending').sort(byNewest).slice(0, 8);
  const SENT_ORDER = { pending: 0, accepted: 1, declined: 2, cancelled: 3, expired: 4 };
  const sentSorted = sent.slice().sort((a, b) => ((SENT_ORDER[a.status] ?? 9) - (SENT_ORDER[b.status] ?? 9)) || byNewest(a, b)).slice(0, 15);

  const incomingCard = (req) => `
    <div class="card req-card req-card-action" data-req-card="${esc(req.id)}">
      <div class="req-card-top">
        ${renderAvatar({ name: req.requester_name, photoUrl: req.requester_photo, size: 44 })}
        <div class="req-card-body">
          <strong class="req-name">${esc(req.requester_name)}</strong>
          <div class="req-sub">wants to play · Rating ${esc(req.requester_rating)}</div>
          <div class="req-game">${gameLine(req)}</div>
        </div>
        <span class="skill-badge status-chip">NEW</span>
      </div>
      <div class="req-actions">
        <button class="btn-pill btn-accent btn-sm btn-accept-req" data-req-id="${esc(req.id)}" type="button">
          <span>Accept</span>${icons.check}
        </button>
        <button class="btn-pill btn-outline btn-sm btn-decline-req" data-req-id="${esc(req.id)}" type="button">
          <span>Decline</span>
        </button>
      </div>
    </div>`;

  const historyRow = (req, { who, photo, otherId, mine }) => {
    const match = req.status === 'accepted' ? findMatchFor(req, matches, otherId) : null;
    const note = mine
      ? (req.status === 'pending' ? `Waiting for ${esc(who)} to respond`
        : req.status === 'accepted' ? `${esc(who)} accepted. Match on!`
        : req.status === 'declined' ? `${esc(who)} declined`
        : req.status === 'cancelled' ? 'You cancelled this request'
        : 'This game expired')
      : (req.status === 'accepted' ? 'You accepted. Match on!'
        : req.status === 'declined' ? 'You declined'
        : req.status === 'cancelled' ? `${esc(who)} cancelled the request`
        : 'Expired');
    return `
      <div class="card req-card req-${esc(req.status)}" data-req-card="${esc(req.id)}">
        <div class="req-card-top">
          ${renderAvatar({ name: who, photoUrl: photo, size: 38 })}
          <div class="req-card-body">
            <strong class="req-name">${esc(who)}</strong>
            <div class="req-game">${gameLine(req)}</div>
            <div class="req-sub">${note}</div>
          </div>
          <span class="skill-badge status-chip req-status-${esc(req.status)}">${esc(REQ_STATUS_LABEL[req.status] || String(req.status).toUpperCase())}</span>
        </div>
        ${req.status === 'accepted' && match ? `
          <a href="#/chat/${esc(match.id)}" class="btn-pill btn-sm btn-block req-open-chat"><span>Open chat</span>${icons.chevronRight}</a>` : ''}
        ${mine && req.status === 'pending' ? `
          <div class="req-actions"><button class="btn-pill btn-outline btn-sm btn-cancel-req" data-req-id="${esc(req.id)}" type="button"><span>Cancel request</span></button></div>` : ''}
      </div>`;
  };

  mount.innerHTML = `
    <div class="req-columns">
      <section class="req-section" aria-labelledby="req-in-title">
        <div class="req-section-head">
          <span class="label-upper" id="req-in-title">Requests to your games</span>
          ${waitingForMe.length ? `<span class="badge-mini">${waitingForMe.length} waiting</span>` : ''}
        </div>
        ${waitingForMe.length === 0 ? `
          <div class="card req-empty">No one is waiting on you right now. Players who ask to join your games show up here.</div>
        ` : `<div class="req-list">${waitingForMe.map(incomingCard).join('')}</div>`}
        ${decidedIncoming.length ? `
          <span class="label-upper req-subhead">Recent decisions</span>
          <div class="req-list">${decidedIncoming.map((r) => historyRow(r, { who: r.requester_name, photo: r.requester_photo, otherId: r.requester_id, mine: false })).join('')}</div>
        ` : ''}
      </section>

      <section class="req-section" aria-labelledby="req-out-title">
        <div class="req-section-head">
          <span class="label-upper" id="req-out-title">Requests you sent</span>
          ${sent.filter((r) => r.status === 'pending').length ? `<span class="badge-mini badge-muted">${sent.filter((r) => r.status === 'pending').length} pending</span>` : ''}
        </div>
        ${sentSorted.length === 0 ? `
          <div class="card req-empty">You haven't asked to join a game yet. Open a sport and tap <strong>Request to play</strong>.</div>
        ` : `<div class="req-list">${sentSorted.map((r) => historyRow(r, { who: r.poster_name || 'Player', photo: r.poster_photo, otherId: r.poster_id, mine: true })).join('')}</div>`}
      </section>
    </div>
  `;

  // One action at a time per card; the card stays disabled until the server answers
  const runAction = async (btn, label, fn) => {
    const card = btn.closest('[data-req-card]');
    const buttons = card ? card.querySelectorAll('button') : [btn];
    buttons.forEach((b) => (b.disabled = true));
    const original = btn.innerHTML;
    btn.innerHTML = `<span>${label}</span>`;
    try {
      return await fn();
    } catch (err) {
      buttons.forEach((b) => (b.disabled = false));
      btn.innerHTML = original;
      showToast(err.message || 'Something went wrong. Please try again.', 'error');
      reload();
      return undefined;
    }
  };

  mount.querySelectorAll('.btn-accept-req').forEach((btn) => {
    btn.addEventListener('click', () => runAction(btn, 'Accepting…', async () => {
      const match = await respondToRequest(btn.getAttribute('data-req-id'), true);
      refreshBadges();
      if (match?.id) {
        // The match screen comes first (the chat opens underneath it)
        window.location.hash = `#/chat/${match.id}`;
        celebrateMatch(match.id);
      } else {
        reload();
      }
    }));
  });

  mount.querySelectorAll('.btn-decline-req').forEach((btn) => {
    btn.addEventListener('click', () => runAction(btn, 'Declining…', async () => {
      await respondToRequest(btn.getAttribute('data-req-id'), false);
      showToast('Request declined');
      refreshBadges();
      reload();
    }));
  });

  mount.querySelectorAll('.btn-cancel-req').forEach((btn) => {
    btn.addEventListener('click', () => runAction(btn, 'Cancelling…', async () => {
      await cancelMatchRequest(btn.getAttribute('data-req-id'));
      showToast('Request cancelled');
      reload();
    }));
  });
}

/**
 * Render Past completed matches
 */
async function renderPastMatches(mount, preloadedMatches = null) {
  const matches = preloadedMatches || await getMatches({ status: 'completed' });

  if (!matches || matches.length === 0) {
    mount.innerHTML = renderEmptyState({
      title: 'No completed games yet',
      message: 'Play matches, confirm results with your opponent, and your game history will appear here.',
      icon: icons.matches
    });
    return;
  }

  mount.innerHTML = `
    <div style="display: flex; flex-direction: column; gap: var(--space-sm);">
      ${matches.map((m) => `
        <div class="card" style="padding: 14px;">
          <div style="display: flex; align-items: center; justify-content: space-between;">
            <div style="display: flex; align-items: center; gap: 10px;">
              ${renderAvatar({ name: m.opponent_name, photoUrl: m.opponent_photo, size: 42 })}
              <div>
                <div style="display: flex; align-items: center; gap: 6px;">
                  <strong style="font-size: 0.92rem;">vs ${esc(m.opponent_name)}</strong>
                  ${renderCheckMark(16)}
                </div>
                <div style="font-size: 0.72rem; color: var(--muted); text-transform: capitalize;">
                  1v1 ${esc(m.sport)} · ${esc(m.venue)}
                </div>
              </div>
            </div>
            <div style="text-align: right;">
              <span class="skill-badge ${m.i_won ? 'result-win' : 'result-loss'}">${m.i_won ? 'WIN' : 'LOSS'}</span>
              <div class="elo-delta ${m.i_won ? 'up' : 'down'}">
                ${m.my_rating_change !== null ? `${m.my_rating_change > 0 ? '+' : ''}${m.my_rating_change}` : `${m.i_won ? '+' : '-'}${m.rating_delta || 0}`} Elo
              </div>
            </div>
          </div>
        </div>
      `).join('')}
    </div>
  `;
}
