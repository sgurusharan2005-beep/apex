/**
 * APEX 1-to-1 Match Chat Detail View
 * 
 * - Real-time 1v1 messaging (Supabase Realtime)
 * - Match Agreement Bar: agree venue & time
 * - Result Reporting & Confirmation workflow:
 *   1. One player reports winner
 *   2. Opponent confirms
 *   3. Elo rating automatically calculates & updates
 * - Auto-scroll, message bubbles & timestamps
 */

import { icons } from '../icons.js';
import { esc, renderAvatar, renderCheckMark } from '../components.js';
import { getCurrentUser, getCurrentProfile } from '../auth.js';
import { getMatches, agreeVenueAndTime, reportMatchResult, confirmMatchResult } from '../services/matches.js';
import { getMatchMessages, sendChatMessage, subscribeToMatchMessages } from '../services/chat.js';
import { renderSafetyBanner } from '../services/safety.js';

let activeChatCleanup = null;

export async function renderChatDetailView(container, matchId) {
  // Clean up previous subscription
  if (typeof activeChatCleanup === 'function') {
    activeChatCleanup();
    activeChatCleanup = null;
  }

  const currentUser = await getCurrentUser();
  if (!currentUser) {
    window.location.hash = '#/chat';
    return;
  }

  const matches = await getMatches({ status: 'all' });
  const match = matches.find((m) => m.id === matchId);

  if (!match) {
    container.innerHTML = `
      <div style="padding: 32px 16px; text-align: center;">
        <h3>Match not found</h3>
        <p class="text-muted" style="margin: 8px 0 16px;">This match may have expired or was cancelled.</p>
        <a href="#/chat" class="btn-pill btn-sm">Back to Chats</a>
      </div>
    `;
    return;
  }

  const myProfile = await getCurrentProfile();
  const opponentName = match.opponent_name || 'Opponent';
  const sportName = match.sport.charAt(0).toUpperCase() + match.sport.slice(1);

  container.innerHTML = `
    <section class="chat-detail-section">
      
      <!-- Top Bar -->
      <div class="chat-header-bar">
        <div style="display: flex; align-items: center; gap: 10px;">
          <a href="#/chat" class="btn-pill btn-outline btn-sm" style="padding: 6px 10px;" aria-label="Back">
            ${icons.chevronLeft}
          </a>
          ${renderAvatar({ name: opponentName, photoUrl: match.opponent_photo, size: 40 })}
          <div>
            <div style="display: flex; align-items: center; gap: 6px;">
              <strong style="font-size: 0.95rem;">${esc(opponentName)}</strong>
              ${match.status === 'completed' ? renderCheckMark(16) : ''}
            </div>
            <div style="font-size: 0.72rem; color: var(--muted); text-transform: uppercase;">
              ${esc(sportName)} · Rating ${match.opponent_rating}
            </div>
          </div>
        </div>

        <span class="skill-badge ${match.status === 'completed' ? 'beginner' : 'intermediate'}">
          ${match.status.toUpperCase()}
        </span>
      </div>

      <!-- X6: Safety Reminder Banner -->
      ${renderSafetyBanner()}

      <!-- Match Agreement & Result Workflow Card -->
      <div class="card match-hub-card" id="match-hub-box" style="margin: 12px 0; padding: 12px 14px;">
        <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px dashed var(--outline-subtle); padding-bottom: 8px;">
          <div style="display: flex; align-items: center; gap: 6px; font-size: 0.82rem;">
            ${icons.pin}
            <span>Venue: <strong id="hub-venue">${esc(match.venue)}</strong></span>
          </div>
          <div style="display: flex; align-items: center; gap: 6px; font-size: 0.82rem;">
            ${icons.clock}
            <span id="hub-time">${esc(match.scheduled_date)} · ${esc(match.time_slot)}</span>
          </div>
        </div>

        <!-- Venue update quick button -->
        ${match.status === 'active' && match.result_status === 'none' ? `
          <div style="display: flex; justify-content: flex-end; margin-top: 6px;">
            <button id="btn-edit-venue" class="link-btn" style="font-size: 0.75rem;">
              Update Venue / Time
            </button>
          </div>
        ` : ''}

        <!-- Result Flow Box -->
        <div id="result-workflow-panel" style="margin-top: 8px;">
          ${renderResultWorkflow(match, currentUser.id, opponentName)}
        </div>
      </div>

      <!-- Chat Messages Scroll Container -->
      <div class="chat-messages-container" id="chat-messages-scroll" role="log" aria-live="polite">
        <!-- Message bubbles appended here -->
      </div>

      <!-- Bottom Chat Input Bar -->
      <form class="chat-input-bar" id="chat-input-form">
        <input
          type="text"
          id="chat-message-input"
          class="chat-input-field"
          placeholder="Type a message..."
          maxlength="500"
          autocomplete="off"
          required
        />
        <button type="submit" class="chat-send-btn" aria-label="Send message">
          <svg class="icon-2px" viewBox="0 0 24 24" style="width: 18px; height: 18px;">
            <line x1="22" y1="2" x2="11" y2="13"/>
            <polygon points="22 2 15 22 11 13 2 9 22 2"/>
          </svg>
        </button>
      </form>
    </section>
  `;

  const messagesScroll = container.querySelector('#chat-messages-scroll');
  const inputForm = container.querySelector('#chat-input-form');
  const inputField = container.querySelector('#chat-message-input');
  const resultPanel = container.querySelector('#result-workflow-panel');

  // Load message history
  async function loadHistory() {
    const msgs = await getMatchMessages(match.id);
    if (!msgs || msgs.length === 0) {
      messagesScroll.innerHTML = `
        <div style="text-align: center; padding: 24px 12px; color: var(--muted); font-size: 0.8rem;">
          Match unlocked. Say hello, agree on your court venue, and play!
        </div>
      `;
      return;
    }

    messagesScroll.innerHTML = msgs.map((m) => renderMessageBubble(m, currentUser.id)).join('');
    scrollToBottom();
  }

  function scrollToBottom() {
    messagesScroll.scrollTop = messagesScroll.scrollHeight;
  }

  function appendMessage(msg) {
    const bubble = document.createElement('div');
    bubble.innerHTML = renderMessageBubble(msg, currentUser.id);
    messagesScroll.appendChild(bubble.firstElementChild);
    scrollToBottom();
  }

  // Send message handler
  inputForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = inputField.value.trim();
    if (!text) return;
    inputField.value = '';

    const sent = await sendChatMessage(match.id, text);
    if (sent) {
      appendMessage(sent);
    }
  });

  // Venue update modal
  container.querySelector('#btn-edit-venue')?.addEventListener('click', () => {
    const newVenue = prompt('Enter court or venue name:', match.venue);
    if (newVenue && newVenue.trim()) {
      agreeVenueAndTime(match.id, { venue: newVenue.trim() });
      container.querySelector('#hub-venue').textContent = newVenue.trim();
    }
  });

  // Attach Result Reporting handlers
  attachResultHandlers(container, match, currentUser.id, opponentName, () => {
    // re-render result panel
    resultPanel.innerHTML = renderResultWorkflow(match, currentUser.id, opponentName);
    attachResultHandlers(container, match, currentUser.id, opponentName);
  });

  // Realtime subscription
  activeChatCleanup = subscribeToMatchMessages(match.id, (newMsg) => {
    if (newMsg.sender_id !== currentUser.id) {
      appendMessage(newMsg);
    }
  });

  loadHistory();
}

/**
 * Render individual message bubble
 */
function renderMessageBubble(msg, currentUserId) {
  const isMine = msg.sender_id === currentUserId;
  const time = new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return `
    <div class="message-row ${isMine ? 'mine' : 'theirs'}">
      <div class="message-bubble ${isMine ? 'mine' : 'theirs'}">
        <p class="message-text">${esc(msg.content)}</p>
        <span class="message-time">${time}</span>
      </div>
    </div>
  `;
}

/**
 * Render Result Reporting & Confirmation state
 */
function renderResultWorkflow(match, currentUserId, opponentName) {
  if (match.status === 'completed' || match.result_status === 'confirmed') {
    return `
      <div style="background-color: var(--accent-light); border: 1.5px solid var(--accent); border-radius: var(--radius-sm); padding: 8px 12px; display: flex; align-items: center; justify-content: space-between;">
        <div style="display: flex; align-items: center; gap: 8px;">
          ${renderCheckMark(20)}
          <div>
            <strong style="font-size: 0.85rem; display: block;">Match Confirmed</strong>
            <span style="font-size: 0.72rem; color: var(--muted);">Elo ratings updated</span>
          </div>
        </div>
        <span style="font-family: var(--font-heading); font-weight: 700; color: var(--accent-pressed); font-size: 0.95rem;">
          ${match.rating_delta ? `±${match.rating_delta} pts` : 'Recorded'}
        </span>
      </div>
    `;
  }

  if (match.result_status === 'pending_confirmation') {
    const isReporter = match.reported_by_id === currentUserId;

    if (isReporter) {
      return `
        <div style="background-color: #FEF9E7; border: 1.5px solid #F9E79F; border-radius: var(--radius-sm); padding: 8px 12px; text-align: center;">
          <span style="font-size: 0.82rem; font-weight: 600;">Result submitted!</span>
          <p class="text-muted" style="font-size: 0.75rem; margin-top: 2px;">
            Waiting for ${esc(opponentName)} to confirm. Elo updates immediately upon confirmation.
          </p>
        </div>
      `;
    } else {
      // Opponent must confirm
      return `
        <div style="background-color: var(--accent-light); border: 2px solid var(--accent); border-radius: var(--radius-sm); padding: 10px 12px;">
          <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px;">
            ${icons.alert}
            <strong style="font-size: 0.85rem;">Confirm Match Result</strong>
          </div>
          <p style="font-size: 0.78rem; color: var(--muted); margin-bottom: 8px;">
            ${esc(opponentName)} reported the match result. Did you finish the game?
          </p>
          <div style="display: flex; gap: 8px;">
            <button id="btn-confirm-result" class="btn-pill btn-sm" style="flex: 1; background-color: var(--accent); color: #111; padding: 6px 12px;">
              <span>Confirm & Update Elo</span>
            </button>
          </div>
        </div>
      `;
    }
  }

  // No result yet -> "Report Result" action button
  return `
    <div style="display: flex; align-items: center; justify-content: space-between;">
      <span class="text-muted" style="font-size: 0.78rem;">Finished playing?</span>
      <button id="btn-report-result" class="btn-pill btn-outline btn-sm" style="padding: 5px 12px; font-size: 0.76rem;">
        <span>Report Result</span>
      </button>
    </div>
  `;
}

/**
 * Attach action handlers for Result Reporting & Confirmation
 */
function attachResultHandlers(container, match, currentUserId, opponentName, onUpdate) {
  // Report Result
  container.querySelector('#btn-report-result')?.addEventListener('click', async () => {
    const iWon = confirm(`Did you win this 1v1 ${match.sport} match?\n\nOK = I won\nCancel = ${opponentName} won`);
    const winnerId = iWon ? currentUserId : (match.player1_id === currentUserId ? match.player2_id : match.player1_id);

    try {
      await reportMatchResult(match.id, { winnerId });
      match.result_status = 'pending_confirmation';
      match.reported_by_id = currentUserId;
      match.reported_winner_id = winnerId;
      if (typeof onUpdate === 'function') onUpdate();
    } catch (e) {
      alert(e.message || 'Error reporting result.');
    }
  });

  // Confirm Result
  container.querySelector('#btn-confirm-result')?.addEventListener('click', async () => {
    try {
      await confirmMatchResult(match.id);
      match.result_status = 'confirmed';
      match.status = 'completed';
      if (typeof onUpdate === 'function') onUpdate();
    } catch (e) {
      alert(e.message || 'Error confirming result.');
    }
  });
}
