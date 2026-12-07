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

let activeMatchesCleanup = null;

export async function renderMatchesView(container) {
  if (typeof activeMatchesCleanup === 'function') {
    activeMatchesCleanup();
    activeMatchesCleanup = null;
  }
  const user = await getCurrentUser();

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
      if (currentTab === 'requests') renderActiveTab();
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
      renderActiveTab();
      refreshBadges();
    }
  });
  const unsubMatchesP1 = subscribeToTable({
    table: 'matches',
    filter: `player1_id=eq.${user.id}`,
    onEvent: () => {
      clearMemoryCache('matches:');
      renderActiveTab();
      refreshBadges();
    }
  });
  const unsubMatchesP2 = subscribeToTable({
    table: 'matches',
    filter: `player2_id=eq.${user.id}`,
    onEvent: () => {
      clearMemoryCache('matches:');
      renderActiveTab();
      refreshBadges();
    }
  });

  const onLeaveMatches = () => {
    const base = window.location.hash.replace('#/', '').split('?')[0];
    if (base !== 'matches' && typeof activeMatchesCleanup === 'function') {
      activeMatchesCleanup();
      activeMatchesCleanup = null;
    }
  };
  activeMatchesCleanup = () => {
    window.removeEventListener('hashchange', onLeaveMatches);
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

  async function renderActiveTab() {
    const thisReqId = ++activeTabRequestId;
    mountEl.innerHTML = renderSkeletonList(2, 'card');

    try {
      if (currentTab === 'active') {
        const matches = await getMatches({ status: 'active' });
        if (thisReqId !== activeTabRequestId) return;
        renderActiveMatches(mountEl, matches);
      } else if (currentTab === 'requests') {
        const inbox = await getRequestsInbox();
        if (thisReqId !== activeTabRequestId) return;
        renderRequestsInbox(mountEl, () => renderActiveTab(), inbox);
      } else if (currentTab === 'past') {
        const matches = await getMatches({ status: 'completed' });
        if (thisReqId !== activeTabRequestId) return;
        renderPastMatches(mountEl, matches);
      }
    } catch (err) {
      if (thisReqId !== activeTabRequestId) return;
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
            <span class="skill-badge intermediate">${m.result_status === 'pending_confirmation' ? 'RESULT PENDING' : 'ACTIVE'}</span>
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
 * Render Requests Inbox (Incoming & Sent)
 */
async function renderRequestsInbox(mount, reload, preloadedInbox = null) {
  const { incoming, sent } = preloadedInbox || await getRequestsInbox();

  const pendingIncoming = incoming.filter((r) => r.status === 'pending');
  const pastIncoming = incoming.filter((r) => r.status !== 'pending');

  mount.innerHTML = `
    <div>
      <!-- Incoming Requests Section -->
      <span class="label-upper" style="margin-bottom: 8px; display: block;">INCOMING REQUESTS (${pendingIncoming.length})</span>
      
      ${pendingIncoming.length === 0 ? `
        <div class="card" style="text-align: center; padding: 20px 12px; margin-bottom: 16px; border-style: dashed;">
          <p class="text-muted" style="font-size: 0.85rem;">No incoming match requests at the moment.</p>
        </div>
      ` : `
        <div style="display: flex; flex-direction: column; gap: 10px; margin-bottom: 20px;">
          ${pendingIncoming.map((req) => `
            <div class="card" style="padding: 14px;">
              <div style="display: flex; align-items: center; justify-content: space-between;">
                <div style="display: flex; align-items: center; gap: 10px;">
                  ${renderAvatar({ name: req.requester_name, photoUrl: req.requester_photo, size: 44 })}
                  <div>
                    <strong style="font-size: 0.95rem;">${esc(req.requester_name)}</strong>
                    <div style="font-size: 0.75rem; color: var(--muted); text-transform: capitalize;">
                      Wants to play 1v1 ${esc(req.sport)} · Rating ${esc(req.requester_rating)}
                    </div>
                    <div style="font-size: 0.72rem; color: var(--muted);">
                      ${esc(req.place)} · ${esc(formatDateLabel(req.scheduled_date))} · ${esc(formatSlotLabel(req.time_slot))}
                    </div>
                  </div>
                </div>
                <span class="skill-badge beginner">NEW</span>
              </div>

              <div style="display: flex; gap: 8px; margin-top: 14px;">
                <button class="btn-pill btn-accent btn-sm btn-accept-req" data-req-id="${esc(req.id)}" style="flex: 1;">
                  <span>Accept Match</span>
                  ${icons.check}
                </button>
                <button class="btn-pill btn-outline btn-sm btn-decline-req" data-req-id="${esc(req.id)}" style="flex: 1;">
                  <span>Decline</span>
                </button>
              </div>
            </div>
          `).join('')}
        </div>
      `}

      <!-- Sent Requests Section -->
      <span class="label-upper" style="margin-bottom: 8px; display: block;">REQUESTS YOU SENT (${sent.length})</span>
      ${sent.length === 0 ? `
        <div class="card" style="text-align: center; padding: 18px 12px; border-style: dashed;">
          <p class="text-muted" style="font-size: 0.85rem;">You have not sent any requests yet.</p>
        </div>
      ` : `
        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${sent.map((req) => `
            <div class="card" style="padding: 12px 14px; display: flex; align-items: center; justify-content: space-between;">
              <div>
                <strong style="font-size: 0.88rem; text-transform: capitalize;">1v1 ${esc(req.sport)} · ${esc(req.place)}</strong>
                <div style="font-size: 0.75rem; color: var(--muted);">To ${esc(req.poster_name || 'Player')} · ${esc(formatDateLabel(req.scheduled_date))} · ${esc(formatSlotLabel(req.time_slot))}</div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
                <span class="skill-badge status-${esc(req.status)}">
                  ${esc(req.status.toUpperCase())}
                </span>
                ${req.status === 'pending' ? `<button class="link-btn btn-cancel-req" data-req-id="${esc(req.id)}" type="button">Cancel</button>` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      `}
    </div>
  `;

  // Attach Accept & Decline handlers
  mount.querySelectorAll('.btn-accept-req').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-req-id');
      const original = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<span>Accepting...</span>`;
      try {
        const match = await respondToRequest(id, true);
        refreshBadges();
        if (match) {
          showNotificationToast({ title: 'Match on!', body: 'Chat is unlocked. Agree the court and time.' });
          window.location.hash = `#/chat/${match.id}`;
        } else {
          reload();
        }
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = original;
        showToast(err.message || 'Could not accept request.', 'error');
      }
    });
  });

  mount.querySelectorAll('.btn-decline-req').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-req-id');
      btn.disabled = true;
      try {
        await respondToRequest(id, false);
        showToast('Request declined');
      } catch (err) {
        showToast(err.message || 'Could not decline request.', 'error');
      }
      refreshBadges();
      reload();
    });
  });

  mount.querySelectorAll('.btn-cancel-req').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await cancelMatchRequest(btn.getAttribute('data-req-id'));
        showToast('Request cancelled');
      } catch (err) {
        showToast(err.message || 'Could not cancel request.', 'error');
      }
      reload();
    });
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
