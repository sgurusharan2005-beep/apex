/**
 * APEX In-App Notifications Service
 * 
 * - Delivers in-app alerts for:
 *   1. New match requests
 *   2. Accepted matches
 *   3. Declined requests
 *   4. New chat messages
 *   5. Result reported
 *   6. Result confirmed & Elo updated
 * - Realtime push & in-memory caching
 */

import { queryWithRetry, mutateWithTimeout, subscribeToTable, getApiClient, clearMemoryCache } from '../db.js';
import { getCurrentUser } from '../auth.js';
import { esc } from '../components.js';

const LOCAL_NOTIFS_KEY = 'apex_local_notifications';

function getLocalNotifications() {
  try {
    const raw = localStorage.getItem(LOCAL_NOTIFS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function saveLocalNotifications(notifs) {
  try {
    localStorage.setItem(LOCAL_NOTIFS_KEY, JSON.stringify(notifs));
  } catch (e) {}
}

/**
 * Where tapping a notification should take the player.
 * Admin notices (account status, verification, rating, report outcome) open
 * the profile; announcements have no destination: the text is the message.
 */
export function notificationTarget(n) {
  if (n.type === 'announcement') return null;
  if (n.type === 'account_notice' || n.type === 'booking_confirmed' || n.type === 'booking_cancelled') return '#/profile';
  if (n.data?.match_id) return `#/chat/${n.data.match_id}`;
  if (n.type === 'new_request' || n.type === 'request_declined') return '#/matches?tab=requests';
  return '#/matches';
}

/**
 * Quick toast alias
 */
export function showToast(msg, type = 'info') {
  return showNotificationToast({ title: msg, body: '', type });
}

/**
 * Show a quick animated in-app notification toast
 */
export function showNotificationToast({ title, body = '', actionHash = null, type = 'info' }) {
  let toastContainer = document.getElementById('toast-container');
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.id = 'toast-container';
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);
  }

  const toast = document.createElement('div');
  toast.className = `notification-toast${type === 'error' ? ' toast-error' : ''}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.innerHTML = `
    <div style="flex: 1;">
      <strong style="font-size: 0.88rem; display: block; font-family: var(--font-heading);">${esc(title)}</strong>
      ${body ? `<p style="font-size: 0.78rem; color: var(--muted); margin-top: 2px;">${esc(body)}</p>` : ''}
    </div>
  `;

  if (actionHash) {
    toast.style.cursor = 'pointer';
    toast.addEventListener('click', () => {
      window.location.hash = actionHash;
      toast.remove();
    });
  }

  toastContainer.appendChild(toast);
  while (toastContainer.children.length > 2) {
    toastContainer.firstElementChild.remove();
  }

  // Auto-remove after 4 seconds
  setTimeout(() => {
    toast.classList.add('hiding');
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

/**
 * Create a new notification
 */
export async function createNotification({ userId, type, title, body, data = {} }) {
  const notif = {
    id: `notif-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    user_id: userId,
    type,
    title,
    body,
    data,
    is_read: false,
    created_at: new Date().toISOString()
  };

  // The database writes these itself, on the event, so the other player gets
  // them on every device even if this app closes mid-way (backend migrations
  // 005/006/015/016: RPCs, fn_notify_turf_booking, trg_requests_notify_*,
  // trg_matches_notify_opponent). Sending them from here too would duplicate them.
  const DB_GENERATED = [
    'new_request', 'request_accepted', 'request_declined',
    'result_reported', 'result_confirmed', 'result_disputed',
    'match_cancelled', 'match_updated',
    'booking_confirmed', 'booking_cancelled', 'booking_noshow'
  ];
  const sb = getApiClient();
  if (sb && DB_GENERATED.includes(type)) return notif;
  if (sb) {
    // Players can't insert notifications directly (RLS). rpc_notify checks the
    // recipient is you or someone you share a request/match with.
    try {
      const { error } = await mutateWithTimeout({
        table: 'notifications',
        mutationName: 'createNotification',
        cacheKeyToInvalidate: `notifs:${userId}`,
        mutateFn: (client) =>
          client.rpc('rpc_notify', { p_user_id: userId, p_type: type, p_title: title, p_body: body || '', p_data: data || {} })
      });
      if (error) console.warn('[APEX Notifications] could not deliver notification:', error.message);
    } catch (e) {
      console.warn('[APEX Notifications] backend notify warning:', e);
    }
  }

  // Local sync
  const local = getLocalNotifications();
  local.unshift(notif);
  saveLocalNotifications(local);

  return notif;
}

/**
 * Get user's notifications
 */
export async function getUserNotifications(limit = 20) {
  const user = await getCurrentUser();
  if (!user) return [];

  const sb = getApiClient();
  if (sb) {
    const { data } = await queryWithRetry({
      table: 'notifications',
      queryName: 'getUserNotifications',
      cacheKey: `notifs:${user.id}:${limit}`,
      ttlMs: 3000,
      queryFn: async (client) => {
        return client
          .from('notifications')
          .select('id, user_id, type, title, body, data, is_read, created_at')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(limit);
      }
    });

    if (Array.isArray(data)) return data;
  }

  return getLocalNotifications().filter((n) => n.user_id === user.id).slice(0, limit);
}

export const getNotifications = getUserNotifications;

/**
 * Mark notification as read
 */
export async function markNotificationAsRead(id) {
  const user = await getCurrentUser();
  if (!user) return;

  const sb = getApiClient();
  if (sb) {
    try {
      await mutateWithTimeout({
        table: 'notifications',
        mutationName: `markNotificationAsRead_${id}`,
        cacheKeyToInvalidate: `notifs:${user.id}`,
        mutateFn: (client) =>
          client.from('notifications').update({ is_read: true }).eq('id', id).eq('user_id', user.id)
      });
    } catch (e) {}
  }

  const local = getLocalNotifications();
  const idx = local.findIndex((n) => n.id === id);
  if (idx !== -1) {
    local[idx].is_read = true;
    saveLocalNotifications(local);
  }
  clearMemoryCache('notifs:');
}

export const markNotificationRead = markNotificationAsRead;

/**
 * Mark all notifications as read for current user
 */
export async function markAllNotificationsAsRead() {
  const user = await getCurrentUser();
  if (!user) return;

  const sb = getApiClient();
  if (sb) {
    try {
      await mutateWithTimeout({
        table: 'notifications',
        mutationName: 'markAllNotificationsAsRead',
        cacheKeyToInvalidate: `notifs:${user.id}`,
        mutateFn: (client) =>
          client.from('notifications').update({ is_read: true }).eq('user_id', user.id)
      });
    } catch (e) {}
  }

  const local = getLocalNotifications();
  local.forEach((n) => {
    if (n.user_id === user.id) n.is_read = true;
  });
  saveLocalNotifications(local);
  clearMemoryCache('notifs:');
}

export const markAllRead = markAllNotificationsAsRead;

/**
 * Delete one notification (own only; RLS enforces it too)
 */
export async function deleteNotification(id) {
  const user = await getCurrentUser();
  if (!user) return;

  const sb = getSupabase();
  if (sb && !isDemoMode()) {
    const { error } = await mutateWithTimeout({
      table: 'notifications',
      mutationName: `deleteNotification_${id}`,
      cacheKeyToInvalidate: `notifs:${user.id}`,
      mutateFn: (client) => client.from('notifications').delete().eq('id', id).eq('user_id', user.id)
    });
    if (error) throw new Error(error.message || 'Could not delete the notification.');
  }

  saveLocalNotifications(getLocalNotifications().filter((n) => n.id !== id));
  clearMemoryCache('notifs:');
}

/**
 * Delete all of the current user's notifications
 */
export async function deleteAllNotifications() {
  const user = await getCurrentUser();
  if (!user) return;

  const sb = getSupabase();
  if (sb && !isDemoMode()) {
    const { error } = await mutateWithTimeout({
      table: 'notifications',
      mutationName: 'deleteAllNotifications',
      cacheKeyToInvalidate: `notifs:${user.id}`,
      mutateFn: (client) => client.from('notifications').delete().eq('user_id', user.id)
    });
    if (error) throw new Error(error.message || 'Could not clear notifications.');
  }

  saveLocalNotifications(getLocalNotifications().filter((n) => n.user_id !== user.id));
  clearMemoryCache('notifs:');
}

/**
 * Get count of unread notifications for current user
 */
export async function getUnreadNotificationCount() {
  const user = await getCurrentUser();
  if (!user) return 0;
  const notifs = await getUserNotifications(50);
  return notifs.filter((n) => !n.is_read).length;
}

/**
 * Subscribe to realtime notifications for active user
 */
export function subscribeToUserNotifications(userId, onNotification) {
  return subscribeToTable({
    table: 'notifications',
    filter: `user_id=eq.${userId}`,
    onEvent: (payload) => {
      if (payload.eventType === 'INSERT') {
        const notif = payload.new;
        clearMemoryCache('notifs:');
        clearMemoryCache('requests:');
        clearMemoryCache('matches:');
        // "Request accepted" is announced by the full match screen instead;
        // the notification itself stays in the bell list
        if (notif.type !== 'request_accepted') {
          showNotificationToast({
            title: notif.title,
            body: notif.body,
            actionHash: notificationTarget(notif)
          });
        }
        // An admin changed this player's account: let the app re-read standing
        if (notif.type === 'account_notice') window.dispatchEvent(new CustomEvent('apex:account-changed'));
        if (typeof onNotification === 'function') {
          onNotification(notif);
        }
      }
    },
    onReconnect: () => {
      clearMemoryCache('notifs:');
      if (typeof onNotification === 'function') onNotification(null);
    }
  });
}
