/**
 * APEX Partner Notifications Service
 * Uses shared db.js (queryWithRetry, mutateWithTimeout, subscribeToTable) in backend mode
 * and isolated apex_partner_notifications in Demo Mode.
 */

import { queryWithRetry, mutateWithTimeout, subscribeToTable, getApiClient, clearMemoryCache } from '../../../apex-pwa/js/db.js';
import { showNotificationToast } from '../../../apex-pwa/js/services/notifications.js';
import { getCurrentPartnerUser, isPartnerDemoMode } from '../partner-auth.js';

const LOCAL_PARTNER_NOTIFS_KEY = 'apex_partner_notifications';

function readLocalNotifs() {
  try {
    const list = JSON.parse(localStorage.getItem(LOCAL_PARTNER_NOTIFS_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function writeLocalNotifs(list) {
  try {
    localStorage.setItem(LOCAL_PARTNER_NOTIFS_KEY, JSON.stringify(list));
  } catch (e) {}
}

export function addLocalPartnerNotification({ userId, type, title, body, data = {} }) {
  const list = readLocalNotifs();
  const item = {
    id: `pnotif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    user_id: userId,
    type,
    title,
    body,
    data,
    is_read: false,
    created_at: new Date().toISOString()
  };
  list.unshift(item);
  writeLocalNotifs(list);
  return item;
}

export async function getPartnerNotifications(limit = 30) {
  const user = await getCurrentPartnerUser();
  if (!user) return [];

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    const { data } = await queryWithRetry({
      table: 'notifications',
      queryName: 'getPartnerNotifications',
      cacheKey: `partner:notifs:${user.id}:${limit}`,
      queryFn: (client) =>
        client
          .from('notifications')
          .select('id, user_id, type, title, body, data, is_read, created_at')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(limit)
    });
    if (Array.isArray(data)) return data;
  }

  return readLocalNotifs().filter((n) => n.user_id === user.id).slice(0, limit);
}

export async function markPartnerNotificationRead(id) {
  const user = await getCurrentPartnerUser();
  if (!user) return;

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    await mutateWithTimeout({
      table: 'notifications',
      mutationName: `markPartnerNotifRead_${id}`,
      mutateFn: (client) =>
        client.from('notifications').update({ is_read: true }).eq('id', id).eq('user_id', user.id)
    });
    clearMemoryCache('partner:notifs');
    return;
  }

  const list = readLocalNotifs();
  const hit = list.find((n) => n.id === id && n.user_id === user.id);
  if (hit) {
    hit.is_read = true;
    writeLocalNotifs(list);
  }
}

export async function markAllPartnerNotificationsRead() {
  const user = await getCurrentPartnerUser();
  if (!user) return;

  const sb = getApiClient();
  if (sb && !isPartnerDemoMode()) {
    await mutateWithTimeout({
      table: 'notifications',
      mutationName: 'markAllPartnerNotifsRead',
      mutateFn: (client) => client.from('notifications').update({ is_read: true }).eq('user_id', user.id)
    });
    clearMemoryCache('partner:notifs');
    return;
  }

  const list = readLocalNotifs();
  list.forEach((n) => {
    if (n.user_id === user.id) n.is_read = true;
  });
  writeLocalNotifs(list);
}

export async function deletePartnerNotification(id) {
  const user = await getCurrentPartnerUser();
  if (!user) return;

  const sb = getSupabase();
  if (sb && !isPartnerDemoMode()) {
    const { error } = await mutateWithTimeout({
      table: 'notifications',
      mutationName: `deletePartnerNotif_${id}`,
      mutateFn: (client) => client.from('notifications').delete().eq('id', id).eq('user_id', user.id)
    });
    if (error) throw new Error(error.message || 'Could not delete the notification.');
    clearMemoryCache('partner:notifs');
    return;
  }

  writeLocalNotifs(readLocalNotifs().filter((n) => !(n.id === id && n.user_id === user.id)));
}

export async function deleteAllPartnerNotifications() {
  const user = await getCurrentPartnerUser();
  if (!user) return;

  const sb = getSupabase();
  if (sb && !isPartnerDemoMode()) {
    const { error } = await mutateWithTimeout({
      table: 'notifications',
      mutationName: 'deleteAllPartnerNotifs',
      mutateFn: (client) => client.from('notifications').delete().eq('user_id', user.id)
    });
    if (error) throw new Error(error.message || 'Could not clear notifications.');
    clearMemoryCache('partner:notifs');
    return;
  }

  writeLocalNotifs(readLocalNotifs().filter((n) => n.user_id !== user.id));
}

export function resolvePartnerNotifHash(n) {
  if (!n) return '#/today';
  if (n.type === 'booking_confirmed' || n.type === 'booking_cancelled' || n.type === 'booking_noshow') {
    return '#/bookings';
  }
  if (n.type === 'partner_approved') return '#/venue';
  if (n.type === 'partner_rejected') return '#/register';
  return '#/today';
}

export function subscribeToPartnerNotifications(userId, onNotif) {
  if (getApiClient() && !isPartnerDemoMode()) {
    return subscribeToTable({
      table: 'notifications',
      filter: `user_id=eq.${userId}`,
      onEvent: (payload) => {
        if (payload.eventType === 'INSERT') {
          const n = payload.new;
          showNotificationToast({
            title: n.title,
            body: n.body,
            actionHash: resolvePartnerNotifHash(n)
          });
          if (typeof onNotif === 'function') onNotif(n);
        }
      },
      onReconnect: () => {
        if (typeof onNotif === 'function') onNotif(null);
      }
    });
  }

  let seen = new Set(readLocalNotifs().filter((n) => n.user_id === userId).map((n) => n.id));
  const onStorage = (e) => {
    if (e.key !== LOCAL_PARTNER_NOTIFS_KEY) return;
    const latest = readLocalNotifs().filter((n) => n.user_id === userId);
    const fresh = latest.filter((n) => !seen.has(n.id));
    seen = new Set(latest.map((n) => n.id));
    fresh.slice(0, 2).forEach((n) => {
      showNotificationToast({
        title: n.title,
        body: n.body,
        actionHash: resolvePartnerNotifHash(n)
      });
    });
    if (typeof onNotif === 'function') onNotif(fresh[0] || null);
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
