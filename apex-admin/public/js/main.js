/**
 * APEX Admin Console — entry point.
 * Boots the session, renders the shell (sidebar + topbar) and routes
 * hash URLs (#/players/<id>) to lazily-loaded modules.
 */

import { NAV, visibleNav, hasPermission } from './core/rbac.js';
import { getMode, restoreSession, signInWithPassword, signOut, startIdleWatch, onSessionEnded, startTwoStepSetup, verifyTwoStep } from './core/session.js';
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
  partners: () => import('./modules/partners.js'),
  turfs: () => import('./modules/turfs.js'),
  safety: () => import('./modules/safety.js'),
  communication: () => import('./modules/communication.js'),
  audit: () => import('./modules/audit.js'),
  settings: () => import('./modules/settings.js'),
  payments: () => import('./modules/payments.js'),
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
        <h1 id="login-title">${mode === 'api' ? 'Sign in to the admin console' : 'Connect the APEX API to continue'}</h1>
        ${message ? `<p class="notice notice-warn">${esc(message)}</p>` : ''}
        ${mode === 'api'
          ? `<form id="login-form" class="stack" novalidate>
              <label class="field"><span>Work email</span><input name="email" type="email" autocomplete="username" required></label>
              <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required minlength="8"></label>
              <p class="form-error" role="alert" hidden></p>
              <button class="btn btn-primary btn-block" type="submit">Sign in</button>
              <p class="muted small">Admin access is granted by a Super Admin. Player OTP accounts cannot sign in here.</p>
            </form>`
          : `<div class="stack" id="setup-required">
              <p class="muted">The admin console works only through the APEX API, against the live database. There is no demo mode.</p>
              <ol class="steps">
                <li>Run the API: <code>cd backend</code>, set <code>DATABASE_URL</code> (Supabase, AWS or GCP Postgres) in its <code>.env</code>, then <code>npm run migrate</code> and <code>npm start</code>.</li>
                <li>Add this site's address to the API's <code>CORS_ORIGINS</code>.</li>
                <li>Put the API address in <code>apex-admin/public/js/env.js</code> as <code>apiUrl</code>.</li>
                <li>Create the first Super Admin with <code>npm run admin:create</code> in <code>backend/</code>, then reload this page.</li>
              </ol>
            </div>`}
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
      renderTwoStep(await signInWithPassword(form.email.value, form.password.value));
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  });
}

// ------------------------------------------------------------------ two-step verification
const card = (title, body) => `
  <main class="login">
    <section class="login-card" aria-labelledby="login-title">
      <div class="brand brand-lg"><span class="brand-mark">A</span><span>APEX <em>Admin</em></span></div>
      <h1 id="login-title">${title}</h1>
      ${body}
    </section>
  </main>`;

function renderTwoStep({ enrolled }) {
  if (enrolled) renderTwoStepCode();
  else renderTwoStepSetup();
}

async function cancelTwoStep() {
  await doSignOut();
  renderLogin();
}

// Shared submit handling for the code forms
function bindCodeForm(form, onDone) {
  const err = form.querySelector('.form-error');
  const btn = form.querySelector('button[type=submit]');
  const label = btn.textContent;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const code = form.code.value.trim();
    if (!code) {
      err.textContent = 'Enter the code.';
      err.hidden = false;
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Checking…';
    try {
      onDone(await verifyTwoStep(code));
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = label;
      form.code.select();
      if (/expired/i.test(ex.message)) setTimeout(() => cancelTwoStep(), 1500);
    }
  });
  form.querySelector('[data-cancel]')?.addEventListener('click', cancelTwoStep);
}

const codeInput = `<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="6" required autofocus>`;

async function renderTwoStepSetup() {
  document.title = 'Set up two-step verification · APEX Admin';
  app.innerHTML = card('Set up two-step verification', `<div class="stack">${loading()}</div>`);
  let setup;
  try {
    setup = await startTwoStepSetup();
  } catch (ex) {
    app.innerHTML = card('Set up two-step verification', `<p class="notice notice-warn">${esc(ex.message)}</p>
      <button class="btn btn-block" data-cancel>Back to sign in</button>`);
    app.querySelector('[data-cancel]').addEventListener('click', cancelTwoStep);
    return;
  }
  const key = setup.secret.match(/.{1,4}/g).join(' ');
  app.innerHTML = card('Set up two-step verification', `
    <p class="muted">Admin accounts need a code from your phone as well as the password. This takes a minute, once.</p>
    <ol class="steps twostep-steps">
      <li>Install an authenticator app on your phone: Google Authenticator, Microsoft Authenticator or Authy.</li>
      <li>In the app, add an account and scan this code.
        <img class="twostep-qr" src="${esc(setup.qr_code)}" alt="QR code for your authenticator app" width="200" height="200">
        <details class="small"><summary>Can't scan? Type this key instead</summary><code class="twostep-key" id="twostep-key">${esc(key)}</code></details>
      </li>
      <li>Enter the 6-digit code the app shows.</li>
    </ol>
    <form id="twostep-form" class="stack" novalidate>
      <label class="field"><span>6-digit code</span>${codeInput}</label>
      <p class="form-error" role="alert" hidden></p>
      <button class="btn btn-primary btn-block" type="submit">Turn on and continue</button>
      <button class="btn btn-block" type="button" data-cancel>Cancel</button>
    </form>`);
  bindCodeForm(document.getElementById('twostep-form'), ({ admin, recoveryCodes }) => renderRecoveryCodes(admin, recoveryCodes || []));
}

function renderTwoStepCode(useBackup = false) {
  document.title = 'Two-step verification · APEX Admin';
  app.innerHTML = card('Enter your verification code', `
    <form id="twostep-form" class="stack" novalidate>
      <p class="muted">${useBackup ? 'Enter one of the backup codes you saved when you set up two-step verification. Each works once.' : 'Open your authenticator app and enter the 6-digit code for APEX Admin.'}</p>
      <label class="field"><span>${useBackup ? 'Backup code' : '6-digit code'}</span>${useBackup
        ? '<input name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="11" required autofocus placeholder="XXXXX-XXXXX">'
        : codeInput}</label>
      <p class="form-error" role="alert" hidden></p>
      <button class="btn btn-primary btn-block" type="submit">Verify</button>
      <button class="btn btn-ghost btn-block" type="button" data-switch>${useBackup ? 'Use the authenticator app instead' : 'Lost your phone? Use a backup code'}</button>
      <button class="btn btn-block" type="button" data-cancel>Cancel</button>
      <p class="muted small">No phone and no backup codes? A Super Admin can reset two-step verification for you.</p>
    </form>`);
  document.querySelector('[data-switch]').addEventListener('click', () => renderTwoStepCode(!useBackup));
  bindCodeForm(document.getElementById('twostep-form'), ({ admin, usedRecoveryCode, recoveryCodesLeft }) => {
    onSignedIn(admin);
    if (usedRecoveryCode) {
      toast(recoveryCodesLeft > 0
        ? `Backup code used. ${recoveryCodesLeft} left.`
        : 'That was your last backup code. Ask a Super Admin to reset two-step verification so you get new ones.', recoveryCodesLeft > 2 ? 'ok' : 'bad');
    }
  });
}

function renderRecoveryCodes(admin, codes) {
  document.title = 'Save your backup codes · APEX Admin';
  const text = `APEX Admin backup codes for ${admin.email}\nEach code works once. Keep them somewhere safe.\n\n${codes.join('\n')}\n`;
  app.innerHTML = card('Save your backup codes', `
    <div class="stack">
      <p class="notice notice-ok">Two-step verification is on.</p>
      <p class="muted">If you lose your phone, each of these codes lets you sign in once. They are shown <strong>only now</strong>.</p>
      <ul class="twostep-codes" id="twostep-codes">${codes.map((c) => `<li><code>${esc(c)}</code></li>`).join('')}</ul>
      <div class="twostep-actions">
        <button class="btn" type="button" data-copy>Copy</button>
        <button class="btn" type="button" data-download>Download</button>
      </div>
      <label class="check"><input type="checkbox" id="twostep-saved"> I saved these codes</label>
      <button class="btn btn-primary btn-block" type="button" id="twostep-continue" disabled>Continue to the console</button>
    </div>`);
  const cont = document.getElementById('twostep-continue');
  document.getElementById('twostep-saved').addEventListener('change', (e) => (cont.disabled = !e.target.checked));
  app.querySelector('[data-copy]').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Backup codes copied', 'ok');
    } catch (e) {
      toast('Copy failed: select the codes and copy them', 'bad');
    }
  });
  app.querySelector('[data-download]').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = 'apex-admin-backup-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  cont.addEventListener('click', () => onSignedIn(admin));
}

// The API ended the session (refresh token revoked/reused, account removed)
onSessionEnded(() => {
  if (!getAdmin()) return;
  setAdmin(null);
  renderLogin('Your session ended. Please sign in again.');
});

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
          <span class="mode-pill mode-api">Live · APEX API</span>
        </div>
      </aside>
      <div class="sidebar-scrim" data-close-nav></div>
      <div class="main-col">
        <header class="topbar">
          <button class="icon-btn nav-toggle" data-toggle-nav aria-label="Open navigation" aria-controls="sidebar">${icon('menu')}</button>
          <div class="topbar-title" id="topbar-title"></div>
          <div class="topbar-right">
            <button class="icon-btn" data-refresh title="Reload data" aria-label="Reload data">${icon('refresh')}</button>
            <div class="who"><strong>${esc(admin.full_name || admin.email)}</strong><span>${esc(admin.role_name)}</span></div>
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

// ------------------------------------------------------------------ freshness
// Players act all the time: drop the short snapshot cache whenever the admin
// comes back to this tab, so the next screen shows current data.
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
    renderLogin(err?.message && /APEX API client/.test(err.message) ? err.message : 'Could not restore your session. Please sign in again.');
  }
})();
