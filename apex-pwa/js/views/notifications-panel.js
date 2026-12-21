/**
 * APEX Notifications Panel + Live Badges
 *
 * - Bell button in the top bar with unread count
 * - Slide-up sheet listing notifications (tap to jump to the match / requests)
 * - Badges on the Matches (pending requests) and Messages (unread chats) tabs
 */

import { icons } from '../icons.js';
import { esc, renderEmptyState } from '../components.js';
import { getCurrentUser } from '../auth.js';
import { getUserNotifications, markAllNotificationsAsRead, markNotificationAsRead, notificationTarget, deleteNotification, deleteAllNotifications, showToast, showNotificationToast } from '../services/notifications.js';import { getRequestsInbox } from '../services/matches.js';
import { getUnreadMessageCount } from '../services/chat.js';
import { disableWebPush, enableWebPush, getWebPushState } from '../services/web-push.js';

function timeAgo(iso) {
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

const targetHashFor = (n) => notificationTarget(n) || '';

const trashIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l1 13h9l1-13"/><path d="M10 11v5.5M14 11v5.5"/></svg>`;

function setBadge(el, count) {
  if (!el) return;
  if (count > 0) {
    el.textContent = count > 9 ? '9+' : String(count);
    el.hidden = false;
  } else {
    el.hidden = true;
  }
}

/**
 * Refresh bell + tab badges for the signed-in user
 */
export async function refreshBadges() {
  const bellWrap = document.getElementById('btn-notifications');
  const user = await getCurrentUser();

  if (bellWrap) bellWrap.hidden = !user;
  const tabBadges = document.querySelectorAll('[data-badge]');

  if (!user) {
    tabBadges.forEach((b) => (b.hidden = true));
    setBadge(document.getElementById('notif-badge'), 0);
    return;
  }

  try {
    const [notifs, inbox, unreadMsgs] = await Promise.all([
      getUserNotifications(50),
      getRequestsInbox(),
      getUnreadMessageCount()
    ]);
    const unreadNotifs = notifs.filter((n) => !n.is_read).length;
    const pendingReqs = (inbox.incoming || []).filter((r) => r.status === 'pending').length;

    setBadge(document.getElementById('notif-badge'), unreadNotifs);
    document.querySelectorAll('[data-badge="matches"]').forEach((b) => setBadge(b, pendingReqs));
    document.querySelectorAll('[data-badge="chat"]').forEach((b) => setBadge(b, unreadMsgs));
  } catch (e) {
    console.warn('[APEX Badges] refresh failed:', e);
  }
}

let panelCleanupTimer = null;

export function hideNotificationsPanel() {
  const c = document.getElementById('notif-panel-container');
  if (!c) return;
  c.querySelector('.bottom-sheet')?.classList.remove('visible');
  c.querySelector('.bottom-sheet-backdrop')?.classList.remove('visible');
  clearTimeout(panelCleanupTimer);
  panelCleanupTimer = setTimeout(() => (c.innerHTML = ''), 250);
}

export async function showNotificationsPanel(options = {}) {
  clearTimeout(panelCleanupTimer);
  let c = document.getElementById('notif-panel-container');
  if (!c) {
    c = document.createElement('div');
    c.id = 'notif-panel-container';
    document.body.appendChild(c);
  }

  const fetchList = options.getNotifications || (() => getUserNotifications(30));
  const markRead = options.markRead || markNotificationAsRead;
  const markAllRead = options.markAllRead || markAllNotificationsAsRead;
  const resolveHash = options.resolveHash || targetHashFor;
  const emptyMessage = options.emptyMessage || 'Match requests, accepted games and result updates will show up here.';
  const onRefresh = options.onRefresh || refreshBadges;
  const deleteOne = options.deleteOne || deleteNotification;
  const deleteAll = options.deleteAll || deleteAllNotifications;

  const [notifs, pushState] = await Promise.all([
    fetchList(),
    getWebPushState().catch((error) => {
      console.warn('[APEX Push] Could not load notification settings:', error);
      return { visible: false };
    })
  ]);

  let pushDescription = '';
  if (!pushState.supported) pushDescription = 'This browser does not support background alerts.';
  else if (!pushState.enabled) pushDescription = 'Background alerts have not been enabled on the server.';
  else if (!pushState.signedIn) pushDescription = 'Sign in to enable background alerts.';
  else if (pushState.permission === 'denied') pushDescription = 'Notifications are blocked in browser settings.';
  else pushDescription = pushState.subscribed ? 'Alerts can arrive when the app is closed.' : 'Get alerts even when the app is closed.';
  const pushControl = pushState.visible ? `
    <div class="notif-push-control">
      <div>
        <strong>Background alerts</strong>
        <small>${esc(pushDescription)}</small>
      </div>
      ${pushState.enabled && pushState.supported && pushState.signedIn && pushState.permission !== 'denied'
        ? `<button class="link-btn" id="btn-notif-push" type="button" ${pushState.subscribed ? 'aria-pressed="true"' : 'aria-pressed="false"'}>${pushState.subscribed ? 'Turn off' : 'Enable'}</button>`
        : ''}
    </div>
  ` : '';

  c.innerHTML = `
    <div class="bottom-sheet-backdrop visible" id="notif-backdrop" aria-hidden="true"></div>
    <div class="bottom-sheet visible notif-sheet" role="dialog" aria-modal="true" aria-labelledby="notif-title">
      <div class="bottom-sheet-handle"></div>
      <div class="sheet-header">
        <div>
          <span class="label-upper">INBOX</span>
          <h2 id="notif-title" style="font-size: 1.3rem; margin-top: 2px;">Notifications</h2>
        </div>
        <div style="display: flex; gap: 8px; align-items: center;">
          ${notifs.some((n) => !n.is_read) ? `<button class="link-btn" id="btn-notif-read-all" type="button">Mark all read</button>` : ''}
          ${notifs.length ? `<button class="link-btn notif-clear-all" id="btn-notif-clear-all" type="button">Clear all</button>` : ''}
          <button class="sheet-close-btn" id="btn-notif-close" aria-label="Close notifications">${icons.close}</button>
        </div>
      </div>
      ${pushControl}
      <div class="notif-list">
        ${notifs.length === 0
          ? renderEmptyState({
              title: 'You are all caught up',
              message: emptyMessage,
              icon: icons.alert
            })
          : notifs.map((n) => `
            <div class="notif-row" data-row-id="${esc(n.id)}">
              <button type="button" class="notif-item ${n.is_read ? '' : 'unread'}" data-id="${esc(n.id)}" data-hash="${esc(resolveHash(n))}">
                <span class="notif-dot" aria-hidden="true"></span>
                <span class="notif-body">
                  <strong>${esc(n.title)}</strong>
                  <span>${esc(n.body)}</span>
                  <small>${esc(timeAgo(n.created_at))}</small>
                </span>
                ${icons.chevronRight}
              </button>
              <button type="button" class="notif-delete-btn" data-delete-id="${esc(n.id)}" aria-label="Delete notification: ${esc(n.title)}" title="Delete">
                ${trashIcon}
              </button>
            </div>
          `).join('')}
      </div>
    </div>
  `;

  c.querySelector('#notif-backdrop')?.addEventListener('click', hideNotificationsPanel);
  c.querySelector('#btn-notif-close')?.addEventListener('click', hideNotificationsPanel);
  c.querySelector('#btn-notif-push')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      if (pushState.subscribed) {
        await disableWebPush();
        showNotificationToast({ title: 'Background alerts turned off' });
      } else {
        await enableWebPush(options.pushApp || 'player');
        showNotificationToast({ title: 'Background alerts enabled', body: 'You can receive alerts when the app is closed.' });
      }
      showNotificationsPanel(options);
    } catch (error) {
      console.error('[APEX Push] Could not update background notifications:', error);
      showNotificationToast({ title: 'Could not update background alerts', body: error.message, type: 'error' });
      showNotificationsPanel(options);
    }
  });
  c.querySelector('#btn-notif-read-all')?.addEventListener('click', async () => {
    await markAllRead();
    await onRefresh();
    showNotificationsPanel(options);
  });
  c.querySelector('#btn-notif-clear-all')?.addEventListener('click', async () => {
    if (!confirm('Delete all notifications? This cannot be undone.')) return;
    const rows = c.querySelectorAll('.notif-row');
    rows.forEach((r) => r.classList.add('removing'));
    try {
      await deleteAll();
      showNotificationsPanel({ ...options, getNotifications: async () => [] });
      onRefresh();
    } catch (err) {
      rows.forEach((r) => r.classList.remove('removing'));
      showToast(err.message || 'Could not clear notifications.', 'error');
    }
  });

  c.querySelectorAll('.notif-delete-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-delete-id');
      const row = btn.closest('.notif-row');
      btn.disabled = true;
      row?.classList.add('removing');
      try {
        await deleteOne(id);
        // let the slide-out finish, then drop the row (or show the empty state)
        setTimeout(() => {
          row?.remove();
          if (!c.querySelector('.notif-row')) showNotificationsPanel(options);
        }, 200);
        onRefresh();
      } catch (err) {
        row?.classList.remove('removing');
        btn.disabled = false;
        showToast(err.message || 'Could not delete the notification.', 'error');
      }
    });
  });

  c.querySelectorAll('.notif-item').forEach((item) => {
    item.addEventListener('click', async () => {
      await markNotificationAsRead(item.getAttribute('data-id'));
      const hash = item.getAttribute('data-hash');
      if (!hash) {
        // Announcements: reading it is the action; keep the panel open
        item.classList.remove('unread');
        refreshBadges();
        return;
      }
      hideNotificationsPanel();
      onRefresh();
      refreshBadges();
      window.location.hash = hash;
    });
  });
}
