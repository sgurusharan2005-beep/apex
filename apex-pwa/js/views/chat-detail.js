/**
 * APEX 1-to-1 Match Chat & Match Hub
 *
 * - 1v1 messaging (backend realtime in production, cross-tab sync in demo)
 * - Match plan: agree / edit venue, date and time slot (inline form)
 * - Result workflow (no browser dialogs):
 *     1. Either player reports the winner
 *     2. Opponent confirms (Elo updates for both players) or disputes
 * - Safety menu: report, block, unmatch
 * - Read-only archive once the match is completed or cancelled
 */

import { icons } from '../icons.js';
import { esc, renderAvatar, renderCheckMark, renderSkeletonList, localDateStr, formatDateLabel, formatSlotLabel } from '../components.js';
import { subscribeToTable, clearMemoryCache } from '../db.js';
import { getCurrentUser } from '../auth.js';
import { TIME_SLOTS } from '../sports.js';
import { getMatches, agreeVenueAndTime, reportMatchResult, confirmMatchResult, disputeMatchResult } from '../services/matches.js';
import { getMatchMessages, sendChatMessage, subscribeToMatchMessages, markMatchMessagesRead, newMessageId } from '../services/chat.js';
import { groupPosition } from '../chat-grouping.js';
import { withPresenceDot, paintPresence } from '../services/presence.js';
import { createMessageStore, MESSAGE_STATUS } from '../services/chat-store.js';
import { renderSafetyBanner, reportUser, blockUser, unmatch } from '../services/safety.js';
import { showToast } from '../services/notifications.js';
import { refreshBadges } from './notifications-panel.js';

let activeChatCleanup = null;

function cleanupActiveChat() {
  if (typeof activeChatCleanup === 'function') {
    activeChatCleanup();
    activeChatCleanup = null;
  }
}

export async function renderChatDetailView(container, matchId) {
  cleanupActiveChat();

  // The player may navigate away while this chat is still loading; a late
  // render must not paint over the page they moved to
  const stillOnThisChat = () => window.location.hash.includes(matchId);

  const currentUser = await getCurrentUser();
  if (!stillOnThisChat()) return;
  if (!currentUser) {
    window.location.hash = '#/chat';
    return;
  }

  const matches = await getMatches({ status: 'all' });
  if (!stillOnThisChat()) return;
  let match = matches.find((m) => m.id === matchId);

  if (!match) {
    container.innerHTML = `
      <div class="card" style="margin-top: 24px; padding: 32px 16px; text-align: center;">
        <h3>Match not found</h3>
        <p class="text-muted" style="margin: 8px 0 16px;">This match may have expired or was cancelled.</p>
        <a href="#/chat" class="btn-pill btn-sm">Back to Chats</a>
      </div>
    `;
    return;
  }

  const opponentName = match.opponent_name || 'Opponent';
  const sportName = match.sport.charAt(0).toUpperCase() + match.sport.slice(1);
  let editingPlan = false;

  const statusLabel = () =>
    match.status === 'completed' ? 'COMPLETED' : match.status === 'cancelled' ? 'CANCELLED' : match.result_status === 'pending_confirmation' ? 'RESULT PENDING' : match.result_status === 'disputed' ? 'UNDER REVIEW' : 'ACTIVE';

  container.innerHTML = `
    <section class="chat-detail-section">
      <div class="chat-header-bar">
        <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
          <a href="#/chat" class="btn-pill btn-outline btn-sm" style="padding: 6px 10px;" aria-label="Back to chats">
            ${icons.chevronLeft}
          </a>
          ${match.status === 'active'
            ? withPresenceDot(renderAvatar({ name: opponentName, photoUrl: match.opponent_photo, size: 40 }), match.opponent_id)
            : renderAvatar({ name: opponentName, photoUrl: match.opponent_photo, size: 40 })}
          <div style="min-width: 0;">
            <div style="display: flex; align-items: center; gap: 6px;">
              <strong class="truncate" style="font-size: 0.95rem;">${esc(opponentName)}</strong>
              ${match.status === 'completed' ? renderCheckMark(16) : ''}
            </div>
            <div style="font-size: 0.72rem; color: var(--muted); text-transform: uppercase;">
              ${esc(sportName)} · Rating ${esc(match.opponent_rating)}${match.status === 'active' ? `<span class="presence-label" data-presence-user="${esc(match.opponent_id)}"> · Active now</span>` : ''}
            </div>
          </div>
        </div>

        <div style="display: flex; align-items: center; gap: 8px;">
          <span class="skill-badge status-chip" id="match-status-chip">${statusLabel()}</span>
          <div class="menu-wrap">
            <button class="icon-btn" id="btn-match-menu" type="button" aria-label="Match options" aria-haspopup="true" aria-expanded="false">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
            </button>
            <div class="popover-menu" id="match-menu" role="menu" hidden>
              <button type="button" role="menuitem" data-action="report">Report player</button>
              <button type="button" role="menuitem" data-action="block">Block player</button>
              ${match.status === 'active' && match.result_status !== 'disputed' ? `<button type="button" role="menuitem" data-action="unmatch" class="danger">Cancel match</button>` : ''}
            </div>
          </div>
        </div>
      </div>

      ${renderSafetyBanner()}

      <div class="card match-hub-card" id="match-hub-box">
        <div id="match-plan-panel"></div>
        <div id="result-workflow-panel" class="result-panel"></div>
      </div>

      <div class="chat-messages-container" id="chat-messages-scroll" role="log" aria-live="polite" aria-label="Messages">
        ${renderSkeletonList(2, 'text')}
      </div>

      <div id="chat-composer-mount"></div>
    </section>
  `;

  const planPanel = container.querySelector('#match-plan-panel');
  const resultPanel = container.querySelector('#result-workflow-panel');
  const messagesScroll = container.querySelector('#chat-messages-scroll');
  const composerMount = container.querySelector('#chat-composer-mount');
  const statusChip = container.querySelector('#match-status-chip');

  /* ---------------- Match plan (venue / date / time) ---------------- */
  function renderPlan() {
    const canEdit = match.status === 'active' && match.result_status === 'none';
    if (editingPlan && canEdit) {
      const dateVal = /^\d{4}-\d{2}-\d{2}$/.test(match.scheduled_date) ? match.scheduled_date : localDateStr();
      planPanel.innerHTML = `
        <form id="plan-form" class="plan-form" novalidate>
          <span class="label-upper">Agree the plan</span>
          <input id="plan-venue" class="text-input" maxlength="80" value="${esc(match.venue)}" placeholder="Court / venue" aria-label="Venue" />
          <div class="plan-row">
            <input id="plan-date" type="date" class="text-input" min="${localDateStr()}" value="${esc(dateVal)}" aria-label="Date" />
            <select id="plan-slot" class="text-input" aria-label="Time slot">
              ${TIME_SLOTS.map((t) => `<option value="${esc(t.id)}" ${t.id === match.time_slot ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
            </select>
          </div>
          <span class="inline-error" id="plan-error"></span>
          <div class="plan-row">
            <button type="button" class="btn-pill btn-outline btn-sm" id="btn-plan-cancel">Cancel</button>
            <button type="submit" class="btn-pill btn-sm" id="btn-plan-save">Save plan ${icons.check}</button>
          </div>
        </form>
      `;
      planPanel.querySelector('#btn-plan-cancel').addEventListener('click', () => {
        editingPlan = false;
        renderPlan();
      });
      planPanel.querySelector('#plan-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const errEl = planPanel.querySelector('#plan-error');
        try {
          await agreeVenueAndTime(match.id, {
            venue: planPanel.querySelector('#plan-venue').value,
            scheduled_date: planPanel.querySelector('#plan-date').value,
            time_slot: planPanel.querySelector('#plan-slot').value
          });
          match.venue = planPanel.querySelector('#plan-venue').value.trim();
          match.scheduled_date = planPanel.querySelector('#plan-date').value;
          match.time_slot = planPanel.querySelector('#plan-slot').value;
          editingPlan = false;
          renderPlan();
          showToast('Match plan updated. Your opponent has been notified.');
        } catch (err) {
          errEl.textContent = err.message || 'Could not update the plan.';
        }
      });
      planPanel.querySelector('#plan-venue').focus();
      return;
    }

    planPanel.innerHTML = `
      <div class="plan-summary">
        <div class="plan-item">${icons.pin}<span>Venue: <strong id="hub-venue">${esc(match.venue)}</strong></span></div>
        <div class="plan-item">${icons.clock}<span id="hub-time">${esc(formatDateLabel(match.scheduled_date))} · ${esc(formatSlotLabel(match.time_slot))}</span></div>
        ${canEdit ? `<button id="btn-edit-venue" class="link-btn" type="button">Edit plan</button>` : ''}
      </div>
    `;
    planPanel.querySelector('#btn-edit-venue')?.addEventListener('click', () => {
      editingPlan = true;
      renderPlan();
    });
  }

  /* ---------------- Result workflow ---------------- */
  function renderResult() {
    statusChip.textContent = statusLabel();
    const opponentId = match.opponent_id;

    if (match.status === 'cancelled') {
      resultPanel.innerHTML = `<div class="result-box muted">This match was cancelled. Chat is archived.</div>`;
      return;
    }

    if (match.status === 'completed' || match.result_status === 'confirmed') {
      const won = match.i_won;
      const change = match.my_rating_change;
      resultPanel.innerHTML = `
        <div class="result-box ${won ? 'win' : 'loss'}">
          <div style="display: flex; align-items: center; gap: 10px;">
            ${renderCheckMark(22)}
            <div>
              <strong style="font-size: 0.9rem; display: block;">Match confirmed · ${won ? 'You won 🏆' : `${esc(opponentName)} won`}</strong>
              <span style="font-size: 0.74rem; color: var(--muted);">Elo ratings updated for both players</span>
            </div>
          </div>
          <span class="elo-delta ${won ? 'up' : 'down'}" style="font-size: 1rem;">
            ${change !== null && change !== undefined ? `${change > 0 ? '+' : ''}${change}` : `${won ? '+' : '-'}${match.rating_delta || 0}`} Elo
          </span>
        </div>
      `;
      return;
    }

    if (match.result_status === 'disputed') {
      resultPanel.innerHTML = `
        <div class="result-box pending">
          <div>
            <strong style="font-size: 0.86rem; display: block;">Result under review</strong>
            <span style="font-size: 0.75rem; color: var(--muted);">You and ${esc(opponentName)} disagree. APEX will decide; ratings don't change until then, and by at most 16 points.</span>
          </div>
        </div>
      `;
      return;
    }

    if (match.result_status === 'pending_confirmation') {
      const winnerLabel = match.reported_winner_id === currentUser.id ? 'You won' : `${esc(opponentName)} won`;
      if (match.reported_by_id === currentUser.id) {
        resultPanel.innerHTML = `
          <div class="result-box pending">
            <div>
              <strong style="font-size: 0.86rem; display: block;">Result submitted: ${winnerLabel}</strong>
              <span style="font-size: 0.75rem; color: var(--muted);">Waiting for ${esc(opponentName)} to confirm. Elo updates the moment they do, or automatically after 48 hours.</span>
            </div>
          </div>
        `;
        return;
      }
      const theyWon = match.reported_winner_id === opponentId;
      resultPanel.innerHTML = `
        <div class="result-box action">
          <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px;">
            ${icons.alert}
            <strong style="font-size: 0.88rem;">Confirm match result</strong>
          </div>
          <p style="font-size: 0.8rem; color: var(--muted); margin-bottom: 10px;">
            ${esc(opponentName)} reported: <strong style="color: var(--text);">${theyWon ? `${esc(opponentName)} won` : 'You won'}</strong>. Is that right? If you don't answer within 48 hours, it is confirmed automatically.
          </p>
          <div class="btn-row">
            <button id="btn-dispute-result" class="btn-pill btn-outline btn-sm" type="button">No, dispute</button>
            <button id="btn-confirm-result" class="btn-pill btn-sm btn-accent" type="button">Confirm & update Elo</button>
          </div>
        </div>
      `;
      resultPanel.querySelector('#btn-confirm-result').addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        try {
          await confirmMatchResult(match.id);
          await reloadMatch();
          showToast('Result confirmed. Ratings updated!');
        } catch (err) {
          e.currentTarget.disabled = false;
          showToast(err.message || 'Error confirming result.', 'error');
        }
      });
      resultPanel.querySelector('#btn-dispute-result').addEventListener('click', async () => {
        try {
          await disputeMatchResult(match.id);
          await reloadMatch();
          showToast('Result disputed. APEX will review it.');
        } catch (err) {
          showToast(err.message || 'Could not dispute result.', 'error');
        }
      });
      return;
    }

    // No result yet
    resultPanel.innerHTML = `
      <div class="result-box">
        <div>
          <strong style="font-size: 0.86rem; display: block;">Finished playing?</strong>
          <span style="font-size: 0.75rem; color: var(--muted);">Report who won. ${esc(opponentName)} confirms, then Elo updates.</span>
        </div>
        <button id="btn-report-result" class="btn-pill btn-outline btn-sm" type="button">Report result</button>
      </div>
    `;
    resultPanel.querySelector('#btn-report-result').addEventListener('click', () => renderWinnerPicker());
  }

  function renderWinnerPicker() {
    resultPanel.innerHTML = `
      <div class="result-box action">
        <strong style="font-size: 0.88rem; display: block; margin-bottom: 8px;">Who won this ${esc(match.sport)} match?</strong>
        <div class="winner-picker" role="radiogroup" aria-label="Winner">
          <button type="button" class="winner-option" data-winner="${esc(currentUser.id)}" role="radio" aria-checked="false">🏆 I won</button>
          <button type="button" class="winner-option" data-winner="${esc(match.opponent_id)}" role="radio" aria-checked="false">${esc(opponentName)} won</button>
        </div>
        <div class="btn-row" style="margin-top: 10px;">
          <button type="button" class="btn-pill btn-outline btn-sm" id="btn-winner-cancel">Cancel</button>
          <button type="button" class="btn-pill btn-sm btn-accent" id="btn-winner-submit" disabled>Submit result</button>
        </div>
      </div>
    `;
    let chosen = null;
    const submit = resultPanel.querySelector('#btn-winner-submit');
    resultPanel.querySelectorAll('.winner-option').forEach((opt) => {
      opt.addEventListener('click', () => {
        resultPanel.querySelectorAll('.winner-option').forEach((o) => {
          o.classList.remove('active');
          o.setAttribute('aria-checked', 'false');
        });
        opt.classList.add('active');
        opt.setAttribute('aria-checked', 'true');
        chosen = opt.getAttribute('data-winner');
        submit.disabled = false;
      });
    });
    resultPanel.querySelector('#btn-winner-cancel').addEventListener('click', renderResult);
    submit.addEventListener('click', async () => {
      if (!chosen) return;
      submit.disabled = true;
      try {
        await reportMatchResult(match.id, { winnerId: chosen });
        await reloadMatch();
        showToast(`Result sent. Waiting for ${opponentName} to confirm.`);
      } catch (err) {
        submit.disabled = false;
        showToast(err.message || 'Error reporting result.', 'error');
      }
    });
  }

  /* ---------------- Messages ----------------
   * One store holds every message for this chat: server history, live
   * Realtime events and messages still being sent. The thread is always
   * drawn from the store, so a refresh can add messages but never drop one
   * that is still sending or failed. A failed message stays on screen with
   * "Tap to retry"; retrying re-sends the same id, so it is stored once. */
  const store = createMessageStore();
  let historyState = 'loading'; // loading | ready | error
  let historyError = '';
  let historyInFlight = null;

  function isNearBottom() {
    return messagesScroll.scrollHeight - messagesScroll.scrollTop - messagesScroll.clientHeight < 120;
  }

  function renderMessages({ forceBottom = false } = {}) {
    const stick = forceBottom || isNearBottom();
    const msgs = store.list();

    if (msgs.length === 0) {
      if (historyState === 'loading') {
        messagesScroll.innerHTML = renderSkeletonList(2, 'text');
      } else if (historyState === 'error') {
        messagesScroll.innerHTML = `
          <div class="chat-empty-note">
            ${esc(historyError || 'Could not load messages.')}
            <button type="button" class="link-btn" id="btn-chat-reload">Try again</button>
          </div>`;
      } else {
        messagesScroll.innerHTML = `
          <div class="chat-empty-note">
            ${match.status === 'active' ? `Match unlocked 🎉 Say hello to ${esc(opponentName)} and lock in the court.` : 'No messages in this match.'}
          </div>`;
      }
      return;
    }

    const banner = historyState === 'error'
      ? `<div class="chat-sync-note" role="status">${esc(historyError || 'Can’t reach the server.')} Showing messages from earlier. <button type="button" class="link-btn" id="btn-chat-reload">Retry</button></div>`
      : '';
    messagesScroll.innerHTML = banner + renderMessagesWithDays(msgs, currentUser.id);
    if (stick) messagesScroll.scrollTop = messagesScroll.scrollHeight;
  }

  function loadHistory() {
    if (historyInFlight) return historyInFlight;
    historyInFlight = (async () => {
      try {
        const msgs = await getMatchMessages(match.id);
        store.mergeServer(msgs);
        historyState = 'ready';
        historyError = '';
      } catch (err) {
        historyState = 'error';
        historyError = err.message || 'Could not load messages.';
      }
      renderMessages();
      await markReadIfNeeded();
    })().finally(() => {
      historyInFlight = null;
    });
    return historyInFlight;
  }

  let markingRead = false;
  async function markReadIfNeeded() {
    if (markingRead || !store.hasUnreadFrom(currentUser.id)) return;
    markingRead = true;
    try {
      if (await markMatchMessagesRead(match.id)) {
        store.markReadFrom(currentUser.id);
        refreshBadges();
      }
    } catch (e) {
    } finally {
      markingRead = false;
    }
  }

  async function deliver(id, text) {
    store.markSending(id);
    renderMessages({ forceBottom: true });
    try {
      const saved = await sendChatMessage(match.id, text, { id });
      store.mergeServer({ ...saved, id });
    } catch (err) {
      store.markFailed(id, err.message);
      showToast(err.message || 'Message not sent.', 'error');
    }
    renderMessages();
  }

  function sendNew(text) {
    const id = newMessageId();
    store.addPending({
      id,
      match_id: match.id,
      sender_id: currentUser.id,
      content: text,
      is_read: false,
      created_at: new Date().toISOString()
    });
    return deliver(id, text);
  }

  messagesScroll.addEventListener('click', (e) => {
    const retry = e.target.closest('[data-retry-id]');
    if (retry) {
      const msg = store.get(retry.getAttribute('data-retry-id'));
      if (msg && msg._status === MESSAGE_STATUS.FAILED) deliver(msg.id, msg.content);
      return;
    }
    if (e.target.closest('#btn-chat-reload')) loadHistory();
  });

  function renderComposer() {
    const readOnly = match.status !== 'active';
    composerMount.innerHTML = readOnly
      ? `<div class="chat-readonly-note">Chat archived · this match is ${esc(match.status)}.</div>`
      : `
        <div class="chat-quick-replies" aria-label="Quick messages">
          ${QUICK_REPLIES.map((t) => `<button type="button" class="filter-chip" data-quick="${esc(t)}">${esc(t)}</button>`).join('')}
        </div>
        <form class="chat-input-bar" id="chat-input-form">
          <textarea id="chat-message-input" class="chat-input-field chat-input-textarea" rows="1" placeholder="Message ${esc(opponentName)}..." maxlength="2000" autocomplete="off" enterkeyhint="send" aria-label="Type a message. Enter sends, Shift+Enter adds a new line"></textarea>
          <button type="submit" class="chat-send-btn" aria-label="Send message">
            <svg class="icon-2px" viewBox="0 0 24 24" style="width: 18px; height: 18px;"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
          </button>
        </form>
      `;
    const form = composerMount.querySelector('#chat-input-form');
    const input = composerMount.querySelector('#chat-message-input');
    // Grow with the text (up to ~6 lines), like a messaging app
    const autosize = () => {
      if (!input) return;
      input.style.height = 'auto';
      input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
    };
    input?.addEventListener('input', autosize);
    // A quick message fills the box; the player still presses send
    composerMount.querySelectorAll('[data-quick]').forEach((chip) => {
      chip.addEventListener('click', () => {
        input.value = chip.getAttribute('data-quick');
        input.focus();
        input.dispatchEvent(new Event('input'));
      });
    });
    // Enter sends; Shift+Enter is a new line; Enter that only confirms an IME
    // word (Tamil / Hindi keyboards) does nothing
    input?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (e.isComposing || e.keyCode === 229) return;
      if (e.shiftKey) return;
      e.preventDefault();
      form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { cancelable: true }));
    });
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      autosize();
      input.focus();
      sendNew(text);
    });
  }

  async function reloadMatch() {
    const fresh = (await getMatches({ status: 'all' })).find((m) => m.id === match.id);
    if (fresh) {
      const statusChanged = fresh.status !== match.status;
      match = fresh;
      renderPlan();
      renderResult();
      if (statusChanged) renderComposer();
    }
  }

  /* ---------------- Safety menu ---------------- */
  const menuBtn = container.querySelector('#btn-match-menu');
  const menu = container.querySelector('#match-menu');
  const closeMenu = () => {
    menu.hidden = true;
    menuBtn.setAttribute('aria-expanded', 'false');
  };
  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    menuBtn.setAttribute('aria-expanded', String(!menu.hidden));
  });
  const onDocClick = (e) => {
    if (!menu.contains(e.target)) closeMenu();
  };
  document.addEventListener('click', onDocClick);

  menu.querySelectorAll('[data-action]').forEach((item) => {
    item.addEventListener('click', async () => {
      closeMenu();
      const action = item.getAttribute('data-action');
      try {
        if (action === 'report') {
          showReportSheet(match.opponent_id, opponentName);
        } else if (action === 'block') {
          if (!confirm(`Block ${opponentName}? You won't see each other's posts.`)) return;
          await blockUser(match.opponent_id);
          showToast(`${opponentName} has been blocked.`);
        } else if (action === 'unmatch') {
          if (!confirm(`Cancel this match with ${opponentName}? The chat will be archived.`)) return;
          await unmatch(match.id, 'Cancelled by player');
          await reloadMatch();
          showToast('Match cancelled.');
        }
      } catch (err) {
        showToast(err.message || 'Action failed.', 'error');
      }
    });
  });

  /* ---------------- Live updates ---------------- */
  const onDataChanged = async (e) => {
    const keys = e.detail?.keys || [];
    if (keys.includes('apex_local_matches')) await reloadMatch();
    if (keys.some((k) => k.startsWith('apex_local_messages'))) await loadHistory();
  };
  window.addEventListener('apex:data-changed', onDataChanged);

  const unsubscribeRealtime = subscribeToMatchMessages(match.id, (newMsg) => {
    if (!newMsg) {
      loadHistory();
      return;
    }
    if (store.mergeServer(newMsg)) renderMessages();
    if (newMsg.sender_id !== currentUser.id) markReadIfNeeded();
  });

  const unsubscribeMatchRealtime = subscribeToTable({
    table: 'matches',
    filter: `id=eq.${match.id}`,
    onEvent: () => {
      clearMemoryCache('matches:');
      reloadMatch();
    }
  });

  // Safety net behind Realtime: re-sync every 8s while visible, and straight
  // away when the tab comes back or the network returns
  const pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      loadHistory();
    }
  }, 8000);
  const onVisible = () => {
    if (document.visibilityState === 'visible') loadHistory();
  };
  const onOnline = () => loadHistory();
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', onOnline);

  const onLeave = () => {
    // Only tear down THIS chat's listeners, and only once we've navigated away
    if (activeChatCleanup === myCleanup && !window.location.hash.includes(match.id)) cleanupActiveChat();
  };
  const myCleanup = () => {
    clearInterval(pollTimer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('apex:data-changed', onDataChanged);
    window.removeEventListener('hashchange', onLeave);
    document.removeEventListener('click', onDocClick);
    if (typeof unsubscribeRealtime === 'function') unsubscribeRealtime();
    if (typeof unsubscribeMatchRealtime === 'function') unsubscribeMatchRealtime();
  };
  activeChatCleanup = myCleanup;
  window.addEventListener('hashchange', onLeave);

  renderPlan();
  renderResult();
  renderComposer();
  paintPresence();
  loadHistory();
}

const QUICK_REPLIES = ['What time works?', 'Which court?', 'On my way', 'Running 10 min late'];

function renderMessagesWithDays(msgs, currentUserId) {
  let lastDay = '';
  return msgs
    .map((m, i) => {
      const d = new Date(m.created_at);
      const day = localDateStr(d);
      const divider = day !== lastDay ? `<div class="chat-day-divider"><span>${esc(formatDateLabel(day))}</span></div>` : '';
      lastDay = day;
      return divider + renderMessageBubble(m, currentUserId, groupPosition(msgs, i));
    })
    .join('');
}

function renderMessageBubble(msg, currentUserId, { first = true, last = true } = {}) {
  const isMine = msg.sender_id === currentUserId;
  const time = new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const status = msg._status || MESSAGE_STATUS.SENT;
  let meta = `${esc(time)}${isMine && msg.is_read ? ' · Seen' : ''}`;
  if (status === MESSAGE_STATUS.SENDING) meta = 'Sending…';
  if (status === MESSAGE_STATUS.FAILED) {
    meta = `<button type="button" class="msg-retry" data-retry-id="${esc(msg.id)}" title="${esc(msg._error || '')}">Not sent · Tap to retry</button>`;
  }
  return `
    <div class="message-row ${isMine ? 'mine' : 'theirs'} ${status !== MESSAGE_STATUS.SENT ? `is-${status}` : ''}${first ? '' : ' grouped'}${last ? '' : ' has-next'}" data-msg-id="${esc(msg.id || '')}">
      <div class="message-bubble ${isMine ? 'mine' : 'theirs'}">
        <p class="message-text">${esc(msg.content)}</p>
        ${last ? `<span class="message-time">${meta}</span>` : ''}
      </div>
    </div>
  `;
}

function showReportSheet(targetUserId, name) {
  let c = document.getElementById('report-sheet-container');
  if (!c) {
    c = document.createElement('div');
    c.id = 'report-sheet-container';
    document.body.appendChild(c);
  }
  const reasons = [
    ['no_show', 'Did not show up'],
    ['inappropriate_behavior', 'Inappropriate behaviour'],
    ['harassment', 'Harassment'],
    ['fake_profile', 'Fake profile'],
    ['other', 'Something else']
  ];
  c.innerHTML = `
    <div class="bottom-sheet-backdrop visible" id="report-backdrop"></div>
    <div class="bottom-sheet visible" role="dialog" aria-modal="true" aria-labelledby="report-title">
      <div class="bottom-sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <span class="label-upper">SAFETY</span>
          <h2 id="report-title" style="font-size: 1.25rem; margin-top: 2px;">Report ${esc(name)}</h2>
          <p class="text-muted" style="font-size: 0.82rem; margin-top: 4px;">Reports are confidential. Our team reviews every report.</p>
        </div>
        <button class="sheet-close-btn" id="btn-report-close" aria-label="Close">${icons.close}</button>
      </div>
      <form id="report-form" style="display: flex; flex-direction: column; gap: 10px; margin-top: 12px;">
        <div class="pill-radio-group">
          ${reasons.map(([id, label], i) => `<button type="button" class="pill-radio ${i === 0 ? 'active' : ''}" data-reason="${id}">${label}</button>`).join('')}
        </div>
        <textarea id="report-details" class="text-input" rows="3" maxlength="1000" placeholder="Add details (optional)"></textarea>
        <button type="submit" class="btn-pill btn-block">Submit report</button>
      </form>
    </div>
  `;
  const close = () => (c.innerHTML = '');
  c.querySelector('#report-backdrop').addEventListener('click', close);
  c.querySelector('#btn-report-close').addEventListener('click', close);
  let reason = reasons[0][0];
  c.querySelectorAll('[data-reason]').forEach((b) =>
    b.addEventListener('click', () => {
      c.querySelectorAll('[data-reason]').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      reason = b.getAttribute('data-reason');
    })
  );
  c.querySelector('#report-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await reportUser({ targetUserId, reason, details: c.querySelector('#report-details').value });
      close();
      showToast('Report submitted. Thank you for keeping APEX safe.');
    } catch (err) {
      showToast(err.message || 'Could not submit report.', 'error');
    }
  });
}
