/**
 * APEX Admin Console — entry point.
 * Boots the session, renders the shell (sidebar + topbar) and routes
 * hash URLs (#/players/<id>) to lazily-loaded modules.
 */

import { NAV, ROLES, visibleNav, hasPermission } from './core/rbac.js';
import { getMode, restoreSession, signInWithPassword, signInDemo, signOut, startIdleWatch } from './core/session.js';
import { setAdmin, getAdmin, invalidate } from './core/store.js';
import { esc } from './core/format.js';
import { icon } from './ui/icons.js';
import { loading, errorState, toast } from './ui/components.js';

const MODULES = {
  dashboard: () => import('./modules/dashboard.js'),
  analytics: () => import('./modules/analytics.js'),
  players: () => import('./modules/players.js'),
  sports: () => import('./modules/sports.js'),
  matchmaking: () => import('./modules/matchmaking.js'),
  matches: () => import('./modules/matches.js'),
  ratings: () => import('./modules/ratings.js'),
  turfs: () => import('./modules/turfs.js'),
  safety: () => import('./modules/safety.js'),
  partners: () => import('./modules/partners.js'),
  communication: () => import('./modules/communication.js'),
  audit: () => import('./modules/audit.js'),
  settings: () => import('./modules/settings.js'),
  payments: () => import('./modules/planned.js'),
  subscriptions: () => import('./modules/planned.js'),
  tournaments: () => import('./modules/planned.js'),
  marketing: () => import('./modules/planned.js'),
  support: () => import('./modules/planned.js')
};

const app = document.getElementById('app');
let renderToken = 0;

// ------------------------------------------------------------------ login
function renderLogin(message = '') {
  const mode = getMode();
  document.title = 'Sign in · APEX Admin';
  app.innerHTML = `
    <main class="login">
      <section class="login-card" aria-labelledby="login-title">
        <div class="brand brand-lg"><span class="brand-mark">A</span><span>APEX <em>Admin</em></span></div>
        <h1 id="login-title">${mode === 'supabase' ? 'Sign in to the admin console' : 'Demo admin console'}</h1>
        ${message ? `<p class="notice notice-warn">${esc(message)}</p>` : ''}
        ${mode === 'supabase'
          ? `<form id="login-form" class="stack" novalidate>
              <label class="field"><span>Work email</span><input name="email" type="email" autocomplete="username" required></label>
              <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required minlength="8"></label>
              <p class="form-error" role="alert" hidden></p>
              <button class="btn btn-primary btn-block" type="submit">Sign in</button>
              <p class="muted small">Admin access is granted by a Super Admin. Player OTP accounts cannot sign in here.</p>
            </form>`
          : `<p class="muted">Supabase is not configured, so this console acts on the demo data stored in <strong>this browser</strong> by the player app. Pick a role to preview its permissions.</p>
             <form id="demo-form" class="stack">
               <label class="field"><span>Sign in as</span><select name="role">${Object.entries(ROLES)
                 .map(([id, r]) => `<option value="${id}">${esc(r.name)} — ${esc(r.description)}</option>`)
                 .join('')}</select></label>
               <button class="btn btn-primary btn-block" type="submit">Open demo console</button>
             </form>
             <p class="notice notice-warn">${icon('alert', 16)}<span>Demo mode has no password. Configure Supabase keys in <code>js/env.js</code> and run <code>sql/migrations/02_admin_panel.sql</code> before going live.</span></p>`}
      </section>
    </main>`;

  const form = document.getElementById('login-form');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = form.querySelector('.form-error');
    const btn = form.querySelector('button');
    err.hidden = true;
    if (!form.email.value || !form.password.value) {
      err.textContent = 'Enter your email and password.';
      err.hidden = false;
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
      onSignedIn(await signInWithPassword(form.email.value, form.password.value));
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  });
  document.getElementById('demo-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    onSignedIn(signInDemo(e.target.role.value));
  });
}

function onSignedIn(admin) {
  setAdmin(admin);
  startIdleWatch(async () => {
    await doSignOut();
    renderLogin('You were signed out after 30 minutes of inactivity.');
  });
  renderShell();
  if (!location.hash || location.hash === '#/') location.hash = '#/dashboard';
  route();
}

async function doSignOut() {
  await signOut();
  setAdmin(null);
}

// ------------------------------------------------------------------ shell
function renderShell() {
  const admin = getAdmin();
  const mode = getMode();
  app.innerHTML = `
    <a class="skip" href="#main">Skip to content</a>
    <div class="shell">
      <aside class="sidebar" id="sidebar" aria-label="Admin navigation">
        <div class="brand"><span class="brand-mark">A</span><span>APEX <em>Admin</em></span></div>
        <nav><ul>${visibleNav(admin)
          .map((n) =>
            n.group
              ? `<li class="nav-group">${esc(n.group)}</li>`
              : `<li><a href="#/${n.route}" data-route="${n.route}">${icon(n.icon)}<span>${esc(n.label)}</span>${n.status === 'planned' ? '<span class="nav-tag">Soon</span>' : ''}</a></li>`
          )
          .join('')}</ul></nav>
        <div class="sidebar-foot">
          <span class="mode-pill mode-${mode}">${mode === 'supabase' ? 'Live · Supabase' : 'Demo · this browser'}</span>
        </div>
      </aside>
      <div class="sidebar-scrim" data-close-nav></div>
      <div class="main-col">
        <header class="topbar">
          <button class="icon-btn nav-toggle" data-toggle-nav aria-label="Open navigation" aria-controls="sidebar">${icon('menu')}</button>
          <div class="topbar-title" id="topbar-title"></div>
          <div class="topbar-right">
            <button class="icon-btn" data-refresh title="Reload data" aria-label="Reload data">${icon('refresh')}</button>
            <div class="who"><strong>${esc(admin.full_name || admin.email)}</strong><span>${esc(admin.role_name)}${admin.demo ? ' · demo' : ''}</span></div>
            <button class="icon-btn" data-signout title="Sign out" aria-label="Sign out">${icon('logout')}</button>
          </div>
        </header>
        <main id="main" class="content" tabindex="-1"></main>
      </div>
    </div>`;

  app.querySelector('[data-toggle-nav]').addEventListener('click', () => document.body.classList.toggle('nav-open'));
  app.querySelector('[data-close-nav]').addEventListener('click', () => document.body.classList.remove('nav-open'));
  app.querySelector('[data-refresh]').addEventListener('click', () => {
    invalidate();
    route();
    toast('Data reloaded');
  });
  app.querySelector('[data-signout]').addEventListener('click', async () => {
    await doSignOut();
    location.hash = '';
    renderLogin();
  });
}

// ------------------------------------------------------------------ router
async function route() {
  const admin = getAdmin();
  if (!admin) return;
  const main = document.getElementById('main');
  if (!main) return;
  document.body.classList.remove('nav-open');

  const [name = 'dashboard', ...params] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const navItem = NAV.find((n) => n.route === name);
  const token = ++renderToken;

  app.querySelectorAll('[data-route]').forEach((a) => a.classList.toggle('is-active', a.dataset.route === name));
  document.getElementById('topbar-title').textContent = navItem?.label || '';
  document.title = `${navItem?.label || 'Not found'} · APEX Admin`;

  if (!navItem || !MODULES[name]) {
    main.innerHTML = `<div class="state state-empty"><strong>Page not found</strong><a class="btn btn-sm" href="#/dashboard">Go to dashboard</a></div>`;
    return;
  }
  if (!hasPermission(admin, navItem.perm)) {
    main.innerHTML = `<div class="state state-error">${icon('shield', 22)}<strong>No access</strong><span>Your role (${esc(admin.role_name)}) does not include “${esc(navItem.perm)}”.</span></div>`;
    return;
  }

  main.innerHTML = loading();
  try {
    const mod = await MODULES[name]();
    if (token !== renderToken) return; // a newer navigation won
    const view = document.createElement('div');
    view.className = 'view';
    main.replaceChildren(view);
    await mod.render(view, { name, params, navItem, rerender: route, isCurrent: () => token === renderToken });
    main.focus({ preventScroll: true });
  } catch (err) {
    console.error('[APEX Admin]', err);
    if (token !== renderToken) return;
    main.innerHTML = errorState(err);
    main.querySelector('[data-action=retry]')?.addEventListener('click', () => {
      invalidate();
      route();
    });
  }
}

window.addEventListener('hashchange', route);

// ------------------------------------------------------------------ live link to the player app
// Demo (same origin via `npm run dev`): the player app writes apex_* keys in
// another tab → the browser fires `storage` here → drop the cache and redraw,
// unless the admin is mid-edit (open dialog or focused field).
// Live: the snapshot cache is short; also drop it whenever the tab regains focus.
let syncTimer = null;
window.addEventListener('storage', (e) => {
  if (!getAdmin() || getMode() !== 'demo' || !e.key || !e.key.startsWith('apex_')) return;
  if (e.key.startsWith('apex-admin') || e.key === 'apex_admin_demo_session') return;
  invalidate();
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    const busy = document.querySelector('.modal-backdrop') || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
    if (!busy) route();
  }, 400);
});
window.addEventListener('focus', () => getAdmin() && invalidate());

// ------------------------------------------------------------------ boot
(async function boot() {
  app.innerHTML = loading('Starting admin console…');
  try {
    const admin = await restoreSession();
    if (admin) onSignedIn(admin);
    else renderLogin();
  } catch (err) {
    console.error(err);
    renderLogin('Could not restore your session. Please sign in again.');
  }
})();
