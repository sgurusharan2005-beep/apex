/**
 * APEX Main Application Entry Point
 * 
 * - App shell management & routing
 * - Bottom navigation tab switching (Home, Matches, Chat, Profile)
 * - Splash screen lifecycle with logo
 * - PWA registration & install prompt handler
 * - Online / offline connectivity monitoring
 */

import { checkConfigStatus } from './config.js';
import { ensureSessionReady, getSupabase, clearMemoryCache } from './db.js';
import { getCurrentUser, isDemoMode } from './auth.js';
import { showLoginSheet } from './auth/login-sheet.js';
import { renderHomeView } from './views/home.js';
import { renderMatchesView } from './views/matches.js';
import { renderChatView } from './views/chat.js';
import { renderChatDetailView } from './views/chat-detail.js';
import { renderProfileView } from './views/profile.js';
import { renderSportDiscoveryView } from './views/sport-discovery.js';
import { showPostGameModal } from './views/post-game.js';
import { renderTurfsPage, renderTurfDetailPage } from './views/turf-booking.js';
import { subscribeToUserNotifications, getUserNotifications, showNotificationToast, notificationTarget, showToast } from './services/notifications.js';
import { renderAccountBanner } from './views/account-banner.js';
import { showNotificationsPanel, refreshBadges } from './views/notifications-panel.js';
import { checkAndShowMatchCelebration, celebrateMatch } from './views/match-celebration.js';
import { onAuthStateChange } from './auth.js';
import { maybeAskForResult } from './views/result-prompt.js';
import { initPresence } from './services/presence.js';
import { LOCAL_PRESENCE_KEY } from './presence-core.js';
import { renderCompeteView } from './views/compete.js';

// DOM Elements
const $appContent = document.getElementById('app-content');
const $splash = document.getElementById('splash-screen');
const $statusBanner = document.getElementById('status-banner');
const $installBtn = document.getElementById('btn-install-app');
const $navTabs = document.querySelectorAll('.nav-tab');

// Deferred install prompt for PWA
let deferredInstallPrompt = null;

/**
 * Route table
 */
const routes = {
  '': renderHomeView,
  'matches': renderMatchesView,
  'chat': renderChatView,
  'messages': renderChatView,
  'profile': renderProfileView
};

/**
 * Router dispatcher
 */
/** The top bar is position:fixed; keep --topbar-h equal to its real height
 *  so the page (and sticky chat header) start right below it. */
function trackTopbarHeight() {
  const bar = document.querySelector('.topbar');
  if (!bar) return;
  const apply = () => document.documentElement.style.setProperty('--topbar-h', `${Math.ceil(bar.getBoundingClientRect().height)}px`);
  apply();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(apply).observe(bar);
  else window.addEventListener('resize', apply);
}
trackTopbarHeight();

function handleRoute() {
  const hash = window.location.hash.replace('#/', '').replace('#', '').split('?')[0].trim();
  const segments = hash.split('/');
  const baseRoute = segments[0];
  const container = document.getElementById('app-content') || $appContent;
  // Lets CSS hide the floating "+" inside an open chat (it has its own input bar)
  document.body.dataset.route = (baseRoute === 'chat' || baseRoute === 'messages') && segments[1] ? 'chat-detail' : (baseRoute || 'home');

  if (container) {
    if (baseRoute === 'sport') {
      const sportId = segments[1] || 'badminton';
      renderSportDiscoveryView(container, sportId);
    } else if (baseRoute === 'post-game') {
      renderHomeView(container);
      showPostGameModal({ onComplete: () => { window.location.hash = '#/'; } });
    } else if (baseRoute === 'turfs' || baseRoute === 'partners') {
      renderTurfsPage(container);
    } else if ((baseRoute === 'turf' || baseRoute === 'partner') && segments[1]) {
      renderTurfDetailPage(container, segments[1]);
    } else if (baseRoute === 'compete') {
      renderCompeteView(container);
    } else if (baseRoute === 'recent-posts') {
      renderHomeView(container).then(() => {
        setTimeout(() => {
          const el = document.getElementById('recent-posts-section');
          if (el) el.scrollIntoView({ behavior: 'smooth' });
        }, 100);
      });
    } else if ((baseRoute === 'chat' || baseRoute === 'messages') && segments[1]) {
      renderChatDetailView(container, segments[1]);
    } else {
      const renderFn = routes[baseRoute] || renderHomeView;
      Promise.resolve(renderFn(container)).catch((err) => {
        console.error('[APEX Router render error]:', err);
      });
    }
  }

  // Update bottom navigation tabs (Home, Matches, Messages, Profile)
  const navTabs = document.querySelectorAll('.nav-tab');
  navTabs.forEach((tab) => {
    const tabRoute = tab.getAttribute('data-route');
    const isHomeContext = (tabRoute === '' && (baseRoute === '' || baseRoute === 'sport' || baseRoute === 'post-game' || baseRoute === 'recent-posts' || baseRoute === 'turfs' || baseRoute === 'turf' || baseRoute === 'partner' || baseRoute === 'partners' || baseRoute === 'compete'));
    const isChatContext = ((tabRoute === 'chat' || tabRoute === 'messages') && (baseRoute === 'chat' || baseRoute === 'messages'));
    const isExactMatch = (tabRoute !== '' && tabRoute === baseRoute);
    const isActive = isHomeContext || isChatContext || isExactMatch;
    
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });

  // Update desktop dropdown menu active items (Home, Matches, Messages, Profile)
  const dropdownItems = document.querySelectorAll('#desktop-dropdown .dropdown-item');
  dropdownItems.forEach((item) => {
    const itemRoute = item.getAttribute('data-route');
    const isHomeContext = (itemRoute === '' && (baseRoute === '' || baseRoute === 'sport' || baseRoute === 'post-game' || baseRoute === 'recent-posts'));
    const isTurfContext = (itemRoute === 'turfs' && (baseRoute === 'turfs' || baseRoute === 'turf' || baseRoute === 'partner' || baseRoute === 'partners'));
    const isChatContext = ((itemRoute === 'chat' || itemRoute === 'messages') && (baseRoute === 'chat' || baseRoute === 'messages'));
    const isExactMatch = (itemRoute !== '' && itemRoute === baseRoute);
    item.classList.toggle('active', isHomeContext || isTurfContext || isChatContext || isExactMatch);
  });

  if (baseRoute !== 'recent-posts') {
    window.scrollTo(0, 0);
  }

  refreshBadges();
  renderAccountBanner();
}

/**
 * Demo mode: keep tabs in sync. When another tab (signed in as the other
 * player) writes data, refresh badges, toast new notifications and re-render
 * the current view if the user is not mid-interaction.
 */
function initCrossTabSync() {
  let timer = null;
  let lastNotifIds = null;
  const changedKeys = new Set();

  async function currentNotifIds() {
    const user = await getCurrentUser();
    if (!user) return new Set();
    try {
      const list = JSON.parse(localStorage.getItem('apex_local_notifications') || '[]');
      return new Set(list.filter((n) => n.user_id === user.id).map((n) => n.id));
    } catch (e) {
      return new Set();
    }
  }
  currentNotifIds().then((ids) => (lastNotifIds = ids));

  window.addEventListener('storage', (e) => {
    if (!e.key || !e.key.startsWith('apex_')) return;
    // The "Active now" heartbeat changes every 10s; it repaints its own dots and must not redraw the page
    if (e.key === LOCAL_PRESENCE_KEY) return;
    // Live (Supabase) mode: the server is the source of truth and Realtime
    // keeps each tab current. The apex_* keys are only local caches here, and
    // re-rendering whenever another tab rewrites them made two open tabs
    // re-render each other several times a second (pages "blinking").
    if (getSupabase() && !isDemoMode()) return;
    changedKeys.add(e.key);
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const keys = [...changedKeys];
      changedKeys.clear();
      // Toast notifications addressed to this tab's user
      const user = await getCurrentUser();
      if (user && keys.includes('apex_local_notifications')) {
        try {
          const list = JSON.parse(localStorage.getItem('apex_local_notifications') || '[]');
          const fresh = list.filter((n) => n.user_id === user.id && lastNotifIds && !lastNotifIds.has(n.id) && n.type !== 'request_accepted');
          fresh.slice(0, 2).forEach((n) =>
            showNotificationToast({
              title: n.title,
              body: n.body,
              actionHash: notificationTarget(n)
            })
          );
        } catch (err) {}
      }
      lastNotifIds = await currentNotifIds();
      refreshBadges();

      // Live refresh of the chat thread is handled by the chat view itself
      window.dispatchEvent(new CustomEvent('apex:data-changed', { detail: { keys } }));

      const route = window.location.hash.replace('#/', '').split('?')[0];

      // A match was made: show the match screen on whatever page this is
      if (user && (keys.includes('apex_local_matches') || keys.includes('apex_local_notifications'))) {
        checkAndShowMatchCelebration();
      }

      const isChatThread = /^(chat|messages)\/./.test(route);
      const busy =
        document.querySelector('.modal-dialog.visible, .bottom-sheet.visible') ||
        (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName));
      if (!isChatThread && !busy) {
        const y = window.scrollY;
        handleRoute();
        window.scrollTo(0, y);
      }
    }, 250);
  });
}

/**
 * Setup Desktop Navigation (Hamburger & Dropdown strictly for desktop)
 */
function initDesktopNavigation() {
  const $hamburger = document.getElementById('desktop-hamburger');
  const $dropdown = document.getElementById('desktop-dropdown');
  const $menuWrap = document.getElementById('desktop-menu-wrap');
  const $headerPostBtn = document.getElementById('btn-header-post');

  window.toggleDesktopDropdown = function(event) {
    if (event && event.stopPropagation) {
      event.stopPropagation();
    }
    const menu = document.getElementById('desktop-dropdown');
    const btn = document.getElementById('desktop-hamburger');
    if (!menu) return;
    const isOpen = menu.classList.contains('show');
    if (isOpen) {
      menu.classList.remove('show');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    } else {
      menu.classList.add('show');
      if (btn) btn.setAttribute('aria-expanded', 'true');
    }
  };

  window.closeDesktopDropdown = function() {
    const menu = document.getElementById('desktop-dropdown');
    const btn = document.getElementById('desktop-hamburger');
    if (menu) menu.classList.remove('show');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  };

  // Close when clicking outside
  document.addEventListener('click', (e) => {
    if ($menuWrap && !$menuWrap.contains(e.target)) {
      window.closeDesktopDropdown();
    }
  });

  // Close on ESC key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      window.closeDesktopDropdown();
      if ($hamburger) $hamburger.focus();
    }
  });

  // Clicking dropdown items closes menu
  if ($dropdown) {
    $dropdown.querySelectorAll('.dropdown-item').forEach((item) => {
      item.addEventListener('click', () => {
        window.closeDesktopDropdown();
      });
    });
  }

  if ($headerPostBtn) {
    $headerPostBtn.addEventListener('click', () => {
      showPostGameModal({ onComplete: () => handleRoute() });
    });
  }

  // Phones: small "+" above the bottom nav
  document.getElementById('btn-post-game')?.addEventListener('click', () => {
    showPostGameModal({ onComplete: () => handleRoute() });
  });
}

/**
 * Dismiss splash screen smoothly
 */
function dismissSplash() {
  const splash = document.getElementById('splash-screen');
  if (!splash) return;
  splash.classList.add('hidden');
  setTimeout(() => {
    splash.style.display = 'none';
  }, 400);
}

/**
 * Setup connectivity status listeners
 */
function initConnectivity() {
  function updateStatus() {
    if (!navigator.onLine) {
      $statusBanner.textContent = 'You are offline. Showing cached content.';
      $statusBanner.className = 'status-banner offline';
    } else {
      $statusBanner.textContent = '';
      $statusBanner.className = 'status-banner';
    }
  }

  window.addEventListener('online', updateStatus);
  window.addEventListener('offline', updateStatus);
  updateStatus();
}

/**
 * Setup PWA installation prompt
 */
function initPwaInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if ($installBtn) {
      $installBtn.style.display = 'inline-flex';
    }
  });

  if ($installBtn) {
    $installBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      console.log(`[APEX PWA] User install choice: ${outcome}`);
      deferredInstallPrompt = null;
      $installBtn.style.display = 'none';
    });
  }

  window.addEventListener('appinstalled', () => {
    console.log('[APEX PWA] App installed successfully');
    if ($installBtn) $installBtn.style.display = 'none';
  });
}

/**
 * Register Service Worker for PWA
 */
function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('./sw.js')
        .then((reg) => {
          console.log('[APEX PWA] Service Worker registered with scope:', reg.scope);
        })
        .catch((err) => {
          console.warn('[APEX PWA] Service Worker registration failed:', err);
        });
    });
  }
}

/**
 * App initialization
 */
async function initApp() {
  console.log('[APEX] Starting Foundation Phase 1...');
  
  // Guarantee splash screen dismisses promptly
  setTimeout(dismissSplash, 600);

  checkConfigStatus();
  initConnectivity();
  initDesktopNavigation();
  initPwaInstall();
  registerServiceWorker();

  // Profile icon guest gate (B4: guest tapping profile icon opens login sheet)
  const $topbarProfile = document.getElementById('topbar-profile');
  if ($topbarProfile) {
    $topbarProfile.addEventListener('click', async (e) => {
      const user = await getCurrentUser();
      if (!user) {
        e.preventDefault();
        showLoginSheet({
          onComplete: () => {
            window.location.hash = '#/profile';
          },
          pendingActionDesc: 'view and edit your profile'
        });
      }
    });
  }

  // Notifications bell
  document.getElementById('btn-notifications')?.addEventListener('click', () => showNotificationsPanel());

  // Live notification subscription + fallback sync across sign-in, tab focus & reconnects
  let activeNotifSub = null;
  let activeNotifUserId = null;
  let seenLiveNotifIds = null;

  async function syncLiveNotifications({ toastNew = true } = {}) {
    const user = await getCurrentUser();
    if (!user) {
      if (activeNotifSub) { try { activeNotifSub(); } catch (e) {} activeNotifSub = null; }
      activeNotifUserId = null;
      seenLiveNotifIds = null;
      return;
    }

    const userChanged = activeNotifUserId !== user.id;
    if (userChanged) {
      if (activeNotifSub) { try { activeNotifSub(); } catch (e) {} activeNotifSub = null; }
      activeNotifUserId = user.id;
      seenLiveNotifIds = null;
      activeNotifSub = subscribeToUserNotifications(user.id, (notif) => {
        if (notif?.id) {
          if (!seenLiveNotifIds) seenLiveNotifIds = new Set();
          seenLiveNotifIds.add(notif.id);
        }
        refreshBadges();
        // Your request was accepted: the match screen is the announcement
        if (notif?.type === 'request_accepted' && notif?.data?.match_id) celebrateMatch(notif.data.match_id);
        // The Matches page refreshes its own lists in place (no full re-render,
        // so nothing flashes and buttons mid-action are left alone)
        window.dispatchEvent(new CustomEvent('apex:live-refresh', { detail: { notification: notif || null } }));
      });
    }

    if (!getSupabase()) return;
    try {
      clearMemoryCache('notifs:');
      const list = await getUserNotifications(20);
      if (!seenLiveNotifIds) {
        seenLiveNotifIds = new Set(list.map((n) => n.id));
      } else {
        const fresh = list.filter((n) => !n.is_read && !seenLiveNotifIds.has(n.id));
        list.forEach((n) => seenLiveNotifIds.add(n.id));
        if (toastNew && fresh.length > 0) {
          clearMemoryCache('requests:');
          clearMemoryCache('matches:');
          fresh.filter((n) => n.type === 'request_accepted' && n.data?.match_id)
            .forEach((n) => celebrateMatch(n.data.match_id));
          fresh.filter((n) => n.type !== 'request_accepted').slice(0, 2).forEach((n) => {
            showNotificationToast({
              title: n.title,
              body: n.body,
              actionHash: notificationTarget(n)
            });
          });
          refreshBadges();
        }
      }
    } catch (e) {}
  }

  // Badges follow auth changes (login / logout / profile save)
  onAuthStateChange(() => {
    refreshBadges();
    syncLiveNotifications({ toastNew: false });
  });

  initCrossTabSync();
  initPresence();

  // Admin decisions reach an open app: realtime account notices (live mode),
  // and a re-check whenever the player comes back to the tab.
  window.addEventListener('apex:account-changed', () => renderAccountBanner({ force: true }));
  // Another tab signed in as a different player (one login per browser): say so before reloading
  window.addEventListener('apex:identity-changed', (e) => showToast(e.detail?.message || 'Your account changed in another tab. Reloading…'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      renderAccountBanner({ force: true });
      syncLiveNotifications({ toastNew: true });
      checkAndShowMatchCelebration();
      maybeAskForResult();
    }
  });
  // Give the first screen (and any match screen) time to appear first
  setTimeout(maybeAskForResult, 2500);
  onAuthStateChange(() => setTimeout(maybeAskForResult, 2500));
  setInterval(() => {
    if (document.visibilityState === 'visible' && getSupabase()) {
      syncLiveNotifications({ toastNew: true });
    }
  }, 15000);
  onAuthStateChange(() => renderAccountBanner({ force: true }));

  // Listen to hash changes for routing
  window.addEventListener('hashchange', handleRoute);

  try {
    handleRoute();
  } catch (err) {
    console.error('[APEX Router initial error]:', err);
  } finally {
    dismissSplash();
  }

  // Non-blocking background session initialization
  ensureSessionReady().then(async () => {
    try {
      await syncLiveNotifications({ toastNew: false });
      const user = await getCurrentUser();
      // Back from a hosted payment page (Stripe / Cashfree)? Verify with the server.
      if (user && /[?&]payment_id=/.test(window.location.href)) {
        const { handlePaymentReturn } = await import('./services/payments.js');
        const r = await handlePaymentReturn();
        if (r?.payment?.status === 'paid') showNotificationToast({ title: 'Payment received', body: 'Your court booking is confirmed.', actionHash: '#/profile' });
        else if (r?.cancelled) showNotificationToast({ title: 'Payment cancelled', body: 'Your court is held for a few minutes. Pay from Profile.', actionHash: '#/profile' });
        else if (r?.payment) showNotificationToast({ title: 'Payment processing', body: "We'll confirm the booking as soon as the bank does.", actionHash: '#/profile' });
        else if (r?.error) showNotificationToast({ title: 'Could not confirm payment', body: r.error, type: 'error' });
        refreshBadges();
      }
      checkAndShowMatchCelebration();
    } catch (e) {
      console.warn('[APEX] Session check non-blocking error:', e);
    }
    refreshBadges();
  }).catch((e) => {
    console.warn('[APEX] Session readiness check error:', e);
  });
}

// Boot on DOM ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
