/**
 * APEX Partner Portal Main Entry Point
 *
 * - Hash routing: #/ (landing), #/register, #/today, #/bookings, #/venue, #/account
 * - Reuses shared db.js, login-sheet.js, notifications-panel.js, and sports.js from apex-pwa
 */

import { checkConfigStatus } from '../../apex-pwa/js/config.js';
import { ensureSessionReady } from '../../apex-pwa/js/db.js';
import { showLoginSheet } from '../../apex-pwa/js/auth/login-sheet.js';
import { showNotificationsPanel } from '../../apex-pwa/js/views/notifications-panel.js';
import {
  getCurrentPartnerUser,
  getPartnerRecord,
  sendPartnerOtp,
  verifyPartnerOtp,
  getPartnerAuthAdapter,
  normalizePhoneNumber,
  onPartnerAuthChange,
  PARTNER_TEST_PHONE_NUMBERS
} from './partner-auth.js';
import {
  getPartnerNotifications,
  markPartnerNotificationRead,
  markAllPartnerNotificationsRead,
  deletePartnerNotification,
  deleteAllPartnerNotifications,
  resolvePartnerNotifHash,
  subscribeToPartnerNotifications
} from './services/partner-notifications.js';
import { getTodayPendingBookingsCount } from './services/partner-bookings.js';
import { renderPartnerLanding } from './views/landing.js';
import { renderRegisterWizard } from './views/register-wizard.js';
import { renderPartnerTodayView } from './views/today.js';
import { renderPartnerBookingsView } from './views/bookings.js';
import { renderPartnerScheduleView } from './views/schedule.js';
import { renderPartnerVenueView } from './views/venue.js';
import { renderPartnerAccountView } from './views/account.js';

const $appContent = document.getElementById('app-content');
const $statusBanner = document.getElementById('status-banner');

export function openPartnerLoginSheet({ onComplete = null, pendingActionDesc = 'manage your venue' } = {}) {
  showLoginSheet({
    eyebrow: 'APEX PARTNER ACCESS',
    title: 'Sign in to APEX Partner',
    pendingActionDesc,
    skipPlayerProfileCheck: true,
    authHandlers: {
      sendOtp: sendPartnerOtp,
      verifyOtp: verifyPartnerOtp,
      getAuthAdapter: getPartnerAuthAdapter,
      normalizePhoneNumber,
      testPhoneNumbers: PARTNER_TEST_PHONE_NUMBERS
    },
    onComplete
  });
}

export async function refreshPartnerBadges() {
  const bell = document.getElementById('btn-notifications');
  const badge = document.getElementById('notif-badge');
  const bookingBadges = document.querySelectorAll('[data-badge="bookings"]');
  const user = await getCurrentPartnerUser();
  if (bell) bell.hidden = !user;
  if (!user) {
    if (badge) badge.hidden = true;
    bookingBadges.forEach((b) => { b.hidden = true; });
    return;
  }
  const [notifs, pendingCount] = await Promise.all([
    getPartnerNotifications(30),
    getTodayPendingBookingsCount()
  ]);
  const unread = notifs.filter((n) => !n.is_read).length;
  if (badge) {
    badge.textContent = unread > 9 ? '9+' : String(unread);
    badge.hidden = unread === 0;
  }
  bookingBadges.forEach((b) => {
    b.textContent = pendingCount > 9 ? '9+' : String(pendingCount);
    b.hidden = pendingCount === 0;
  });
}

let routeSeq = 0;
let activeRouteCleanup = null;

async function handleRoute() {
  if (typeof activeRouteCleanup === 'function') {
    try { activeRouteCleanup(); } catch (e) {}
    activeRouteCleanup = null;
  }
  const seq = ++routeSeq;
  const hash = window.location.hash.replace('#/', '').replace('#', '').split('?')[0].trim();
  const baseRoute = hash.split('/')[0];
  const container = document.getElementById('app-content') || $appContent;
  const user = await getCurrentPartnerUser();
  if (seq !== routeSeq) return;

  // Guest routing
  if (!user) {
    if (baseRoute !== '') {
      renderPartnerLanding(container);
      openPartnerLoginSheet({
        pendingActionDesc: 'access your partner dashboard',
        onComplete: () => handleRoute()
      });
    } else {
      renderPartnerLanding(container);
    }
    updateNavState('');
    refreshPartnerBadges();
    return;
  }

  // Authenticated partner routing: mandatory registration until submitted/approved
  const record = await getPartnerRecord();
  if (seq !== routeSeq) return;
  const status = record?.partner?.status || 'draft';
  const pct = record?.partner?.completion_percentage || 0;
  const needsWizard = status === 'draft' || pct < 100;

  let effectiveRoute = baseRoute || (needsWizard ? 'register' : 'today');
  if (needsWizard && !['register', 'account'].includes(effectiveRoute)) {
    effectiveRoute = 'register';
    if (window.location.hash !== '#/register') {
      window.location.hash = '#/register';
      return;
    }
  }

  const routes = {
    register: renderRegisterWizard,
    today: renderPartnerTodayView,
    bookings: renderPartnerBookingsView,
    schedule: renderPartnerScheduleView,
    venue: renderPartnerVenueView,
    account: renderPartnerAccountView
  };

  const fn = routes[effectiveRoute] || renderRegisterWizard;
  Promise.resolve(fn(container))
    .then((cleanup) => {
      if (seq !== routeSeq) {
        if (typeof cleanup === 'function') cleanup();
      } else if (typeof cleanup === 'function') {
        activeRouteCleanup = cleanup;
      }
    })
    .catch((err) => {
      console.error('[APEX Partner Router Error]', err);
    });

  updateNavState(effectiveRoute);
  window.scrollTo(0, 0);
  refreshPartnerBadges();
}

function updateNavState(activeRoute) {
  document.querySelectorAll('#partner-bottom-nav .nav-tab').forEach((tab) => {
    const isActive = tab.getAttribute('data-route') === activeRoute;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  document.querySelectorAll('#desktop-dropdown .dropdown-item').forEach((item) => {
    item.classList.toggle('active', item.getAttribute('data-route') === activeRoute);
  });
}

function initConnectivity() {
  const update = () => {
    if (!navigator.onLine) {
      $statusBanner.textContent = 'You are offline. Showing saved venue data.';
      $statusBanner.className = 'status-banner offline';
    } else {
      $statusBanner.textContent = '';
      $statusBanner.className = 'status-banner';
    }
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

function dismissSplash() {
  const s = document.getElementById('splash-screen');
  if (!s) return;
  s.classList.add('hidden');
  setTimeout(() => { s.style.display = 'none'; }, 400);
}

let activeNotifSub = null;
let activeNotifUserId = null;

function ensurePartnerNotifSubscription(user) {
  const uid = user?.id || null;
  if (uid === activeNotifUserId) return;
  if (typeof activeNotifSub === 'function') {
    try { activeNotifSub(); } catch (e) {}
    activeNotifSub = null;
  }
  activeNotifUserId = uid;
  if (uid) {
    activeNotifSub = subscribeToPartnerNotifications(uid, () => refreshPartnerBadges());
  }
}

function registerPartnerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('[APEX Partner SW] Registration skipped:', err?.message || err);
      });
    });
  }
}

async function initPartnerApp() {
  setTimeout(dismissSplash, 500);
  checkConfigStatus();
  initConnectivity();
  registerPartnerServiceWorker();

  document.getElementById('btn-notifications')?.addEventListener('click', () => {
    showNotificationsPanel({
      getNotifications: () => getPartnerNotifications(30),
      markRead: markPartnerNotificationRead,
      markAllRead: markAllPartnerNotificationsRead,
      deleteOne: deletePartnerNotification,
      deleteAll: deleteAllPartnerNotifications,
      resolveHash: resolvePartnerNotifHash,
      emptyMessage: 'Venue approval status and player booking updates will appear here.',
      onRefresh: refreshPartnerBadges,
      pushApp: 'partner'
    });
  });

  document.getElementById('topbar-profile')?.addEventListener('click', async (e) => {
    const user = await getCurrentPartnerUser();
    if (!user) {
      e.preventDefault();
      openPartnerLoginSheet({
        pendingActionDesc: 'open your partner account',
        onComplete: () => { window.location.hash = '#/account'; }
      });
    }
  });

  onPartnerAuthChange(({ user }) => {
    ensurePartnerNotifSubscription(user);
    refreshPartnerBadges();
  });
  window.addEventListener('hashchange', handleRoute);

  try {
    await handleRoute();
  } finally {
    dismissSplash();
  }

  ensureSessionReady().then(async () => {
    const user = await getCurrentPartnerUser();
    ensurePartnerNotifSubscription(user);
  }).catch(() => {});
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPartnerApp);
} else {
  initPartnerApp();
}
