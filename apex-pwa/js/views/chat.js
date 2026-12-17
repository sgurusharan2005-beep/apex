/**
 * APEX Chat Inbox View
 * 
 * - Lists 1-to-1 match conversations
 * - Displays opponent avatar, name, sport, last message snippet & timestamp
 * - Unread count badge
 */

import { icons } from '../icons.js';
import { esc, renderAvatar, renderEmptyState, renderErrorState, renderSkeletonList, localDateStr, formatDateLabel } from '../components.js';
import { getCurrentUser } from '../auth.js';
import { showLoginSheet } from '../auth/login-sheet.js';
import { getConversations } from '../services/chat.js';
import { withPresenceDot, paintPresence } from '../services/presence.js';

export async function renderChatView(container) {
  const user = await getCurrentUser();

  if (!user) {
    container.innerHTML = `
      <section style="margin-top: var(--space-md);">
        <div class="section-header" style="margin-top: 0;">
          <div>
            <span class="label-upper">Messages</span>
            <h2 style="font-size: 1.35rem;">Chat</h2>
          </div>
        </div>

        <div class="card" style="text-align: center; padding: 32px 16px;">
          ${renderAvatar({ name: 'Guest', size: 52 })}
          <h3 style="margin-top: 12px; font-size: 1.15rem;">Sign in to chat</h3>
          <p class="text-muted" style="font-size: 0.85rem; margin: 6px 0 16px;">
            Sign in with phone OTP to chat with matched opponents and agree court venues.
          </p>
          <button id="btn-chat-login" class="btn-pill btn-sm">
            <span>Sign in with Phone</span>
            ${icons.chevronRight}
          </button>
        </div>
      </section>
    `;

    container.querySelector('#btn-chat-login')?.addEventListener('click', () => {
      showLoginSheet({
        pendingActionDesc: 'view your messages',
        onComplete: () => renderChatView(container)
      });
    });
    return;
  }

  container.innerHTML = `
    <section style="margin-top: var(--space-md);">
      <div class="section-header" style="margin-top: 0;">
        <div>
          <span class="label-upper">1v1 Messages</span>
          <h2 style="font-size: 1.35rem;">Opponent Chat</h2>
        </div>
      </div>

      <div id="chat-conversations-list">
        ${renderSkeletonList(3, 'card')}
      </div>
    </section>
  `;

  const listEl = container.querySelector('#chat-conversations-list');

  try {
    const convos = await getConversations();

    if (!convos || convos.length === 0) {
      listEl.innerHTML = renderEmptyState({
        title: 'No conversations yet',
        message: 'When you accept a match request or someone accepts yours, your 1v1 match chat unlocks here.',
        actionLabel: 'Browse open games',
        actionId: 'btn-browse-for-chat',
        icon: icons.chat
      });

      listEl.querySelector('#btn-browse-for-chat')?.addEventListener('click', () => {
        window.location.hash = '#/';
      });
      return;
    }

    listEl.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 8px;">
        ${convos.map((c) => {
          const m = c.match;
          const last = new Date(c.lastTime);
          const timeFormatted = localDateStr(last) === localDateStr()
            ? last.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : formatDateLabel(localDateStr(last));
          const statusTag = m.status === 'completed' ? 'Completed' : m.status === 'cancelled' ? 'Cancelled' : m.result_status === 'pending_confirmation' ? 'Result pending' : '';

          return `
            <a href="#/chat/${esc(m.id)}" class="card convo-item" style="display: flex; align-items: center; gap: 12px; text-decoration: none; color: var(--text); padding: 14px;">
              ${m.status === 'active'
                ? withPresenceDot(renderAvatar({ name: m.opponent_name, photoUrl: m.opponent_photo, size: 48 }), m.opponent_id)
                : renderAvatar({ name: m.opponent_name, photoUrl: m.opponent_photo, size: 48 })}
              <div style="flex: 1; overflow: hidden;">
                <div style="display: flex; align-items: baseline; justify-content: space-between;">
                  <strong style="font-size: 0.95rem;">${esc(m.opponent_name)}</strong>
                  <span style="font-size: 0.72rem; color: var(--muted);">${timeFormatted}</span>
                </div>
                <div style="font-size: 0.75rem; color: var(--muted); margin-bottom: 2px; text-transform: capitalize;">
                  1v1 ${esc(m.sport)} · Rating ${esc(m.opponent_rating)}${statusTag ? ` · <span class="convo-status">${statusTag}</span>` : ''}
                </div>
                <p class="${c.unreadCount > 0 ? 'convo-unread' : ''}" style="font-size: 0.82rem; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                  ${esc(c.lastMessage)}
                </p>
              </div>
              ${c.unreadCount > 0 ? `<span class="unread-badge">${c.unreadCount}</span>` : ''}
            </a>
          `;
        }).join('')}
      </div>
    `;
    paintPresence();
  } catch (err) {
    listEl.innerHTML = renderErrorState({
      message: 'Unable to load chats. Please check your connection and try again.',
      onRetryId: 'btn-chat-retry'
    });
    listEl.querySelector('#btn-chat-retry')?.addEventListener('click', () => renderChatView(container));
  }
}
