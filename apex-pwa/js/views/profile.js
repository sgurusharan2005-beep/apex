/**
 * APEX Profile View
 * 
 * - Guest mode with Sign In button
 * - Logged-in profile with avatar, name, age, masked phone
 * - Progress completion ring & banner when below 100%
 * - Rating per sport with win/loss record (Phase 4 Elo progression)
 * - Match history list with confirmed Elo deltas
 * - Edit details & Sign Out actions
 */

import { getAllSports } from '../sports.js';
import { icons } from '../icons.js';
import { esc, renderAvatar, renderCheckMark, renderSkeletonList } from '../components.js';
import {
  getCurrentUser,
  getCurrentProfile,
  calculateProfileCompletion,
  signOut,
  switchPlayer,
  isDemoMode
} from '../auth.js';
import { showToast } from '../services/notifications.js';
import { showLoginSheet } from '../auth/login-sheet.js';
import { showProfileSetup } from '../auth/profile-setup.js';
import { getMatches } from '../services/matches.js';
import { renderMyBookings } from './turf-booking.js';
import { getAccountStanding } from '../services/account.js';

export async function renderProfileView(container) {
  container.innerHTML = `
    <section style="margin-top: var(--space-md);">
      <div class="section-header" style="margin-top: 0;">
        <div>
          <span class="label-upper">Player Profile</span>
          <h2 style="font-size: 1.35rem;">Profile</h2>
        </div>
      </div>
      ${renderSkeletonList(3, 'card')}
    </section>
  `;

  const sports = getAllSports();
  const user = await getCurrentUser();
  const profile = user ? await getCurrentProfile(true) : null;
  const isGuest = !user;
  // Verification is granted by an APEX admin (not the same as a complete profile)
  const standing = user ? await getAccountStanding({ force: true }) : null;
  const completion = profile ? calculateProfileCompletion(profile) : 0;
  const isIncomplete = user && completion < 100;

  // Retrieve completed matches for win/loss stats and history
  const completedMatches = user ? await getMatches({ status: 'completed' }) : [];

  // Compute records per sport
  const recordMap = {};
  sports.forEach((s) => {
    recordMap[s.id] = { wins: 0, losses: 0 };
  });

  completedMatches.forEach((m) => {
    const sId = m.sport;
    if (!recordMap[sId]) recordMap[sId] = { wins: 0, losses: 0 };
    const iWon = m.reported_winner_id === user.id;
    if (iWon) recordMap[sId].wins++;
    else recordMap[sId].losses++;
  });

  const totalWins = Object.values(recordMap).reduce((a, r) => a + r.wins, 0);
  const totalLosses = Object.values(recordMap).reduce((a, r) => a + r.losses, 0);
  const ratingsList = sports.map((s) => Number(profile?.sports_ratings?.[s.id]) || s.defaultRating);
  const bestRating = ratingsList.length ? Math.max(...ratingsList) : 1000;

  // Masked phone display
  let maskedPhone = '';
  if (user?.phone) {
    const raw = user.phone;
    maskedPhone = raw.length > 6 ? `${raw.slice(0, raw.length - 4)}••••` : raw;
  }

  // Mini ring calculations for incomplete banner
  const circumference = 125.66; // r = 20
  const strokeOffset = circumference - (circumference * completion) / 100;

  container.innerHTML = `
    <section style="margin-top: var(--space-md);">
      <div class="section-header" style="margin-top: 0;">
        <div>
          <span class="label-upper">Player Profile</span>
          <h2 style="font-size: 1.35rem;">Profile</h2>
        </div>
        ${!isGuest ? `
          <button id="btn-signout" class="btn-pill btn-outline btn-sm" style="padding: 6px 12px; font-size: 0.78rem;">
            <span>Sign out</span>
          </button>
        ` : ''}
      </div>

      <!-- Incomplete Profile Warning Banner -->
      ${isIncomplete ? `
        <div class="profile-incomplete-banner">
          <div class="mini-ring-wrap">
            <svg class="mini-ring-svg" viewBox="0 0 50 50">
              <circle cx="25" cy="25" r="20" fill="none" stroke="var(--outline-subtle)" stroke-width="4" />
              <circle
                cx="25"
                cy="25"
                r="20"
                fill="none"
                stroke="var(--accent)"
                stroke-width="4"
                stroke-linecap="round"
                style="stroke-dasharray: ${circumference}; stroke-dashoffset: ${strokeOffset}; transition: stroke-dashoffset 0.4s ease;"
              />
            </svg>
            <div class="mini-ring-center">${completion}%</div>
          </div>
          <div style="flex: 1;">
            <strong style="font-size: 0.95rem; font-family: var(--font-heading);">Complete your profile</strong>
            <p class="text-muted" style="font-size: 0.8rem; margin: 2px 0 8px;">
              Finish all 4 steps to post games and challenge opponents.
            </p>
            <button id="btn-banner-complete" class="btn-pill btn-sm" style="padding: 6px 14px; font-size: 0.78rem;">
              <span>Complete setup</span>
              ${icons.chevronRight}
            </button>
          </div>
        </div>
      ` : ''}

      <!-- Main Profile Card -->
      <div class="card" style="margin-bottom: var(--space-lg);">
        <div style="display: flex; align-items: center; gap: var(--space-md);">
          ${renderAvatar({
            name: profile?.full_name || 'Guest Player',
            photoUrl: profile?.photo_url || null,
            size: 58
          })}
          <div style="flex: 1;">
            <div style="display: flex; align-items: center; gap: 6px;">
              <h3 style="font-size: 1.2rem;">${esc(profile?.full_name || (isGuest ? 'Guest Player' : 'Player'))}</h3>
              ${completion >= 100 ? renderCheckMark(18) : ''}
              ${standing?.verified ? '<span class="verified-pill" title="Verified by the APEX team">✓ Verified</span>' : ''}
            </div>
            
            ${isGuest ? `
              <p class="text-muted" style="font-size: 0.82rem; margin-top: 2px;">
                Browsing in guest mode
              </p>
            ` : `
              <p class="text-muted" style="font-size: 0.82rem; margin-top: 2px;">
                ${profile?.age ? `${profile.age} yrs · ` : ''}${esc(maskedPhone)}
              </p>
            `}
          </div>
        </div>

        <div style="margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--outline-subtle); display: flex; gap: 8px;">
          ${isGuest ? `
            <button id="btn-profile-login" class="btn-pill btn-block btn-sm">
              <span>Sign in with Phone + OTP</span>
              ${icons.chevronRight}
            </button>
          ` : `
            <button id="btn-profile-edit" class="btn-pill btn-outline btn-block btn-sm">
              <span>${completion < 100 ? 'Resume setup' : 'Edit details'}</span>
            </button>
          `}
        </div>
      </div>

      ${!isGuest ? `
        <div class="stats-strip" aria-label="Your record">
          <div class="stat"><b>${completedMatches.length}</b><span>Games</span></div>
          <div class="stat"><b>${totalWins}</b><span>Wins</span></div>
          <div class="stat"><b>${totalLosses}</b><span>Losses</span></div>
          <div class="stat accent"><b>${bestRating}</b><span>Best Elo</span></div>
        </div>
      ` : ''}

      <!-- Sports & Separate Elo Ratings -->
      <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: var(--space-xs); gap: 8px;">
        <span class="label-upper">SPORT RATINGS · 1V1 ELO</span>
        ${!isGuest ? `
          <button id="btn-profile-edit-sports" type="button" class="link-btn" style="font-size: 0.78rem; font-weight: 600;">
            + Add / edit sports
          </button>
        ` : `<span class="text-muted" style="font-size: 0.75rem;">Win / Loss Record</span>`}
      </div>

      <div class="card" style="padding: var(--space-sm); display: flex; flex-direction: column; gap: 8px;">
        ${sports.map((sport) => {
          const userRatings = profile?.sports_ratings || {};
          const currentRating = userRatings[sport.id] || sport.defaultRating;
          const rec = recordMap[sport.id] || { wins: 0, losses: 0 };
          const userExp = (profile?.sports_experience || []).find((e) => e.sport === sport.id);
          const levelLabel = userExp?.level ? userExp.level.charAt(0).toUpperCase() + userExp.level.slice(1) : 'Standard';

          return `
            <div style="display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; border-radius: var(--radius-sm); background-color: var(--bg); border: 1px solid var(--outline-subtle);">
              <div style="display: flex; align-items: center; gap: 10px;">
                <span style="display: flex; align-items: center; width: 22px; height: 22px;">${sport.icon}</span>
                <div>
                  <strong style="font-family: var(--font-heading); font-size: 0.9rem;">${esc(sport.name)}</strong>
                  <div style="font-size: 0.72rem; color: var(--muted);">${esc(sport.format)} · ${esc(levelLabel)}</div>
                </div>
              </div>
              <div style="text-align: right;">
                <div style="font-family: var(--font-heading); font-weight: 700; font-size: 1.1rem; color: var(--text);">${currentRating}</div>
                <div style="font-size: 0.7rem; color: var(--muted);">${rec.wins}W - ${rec.losses}L</div>
              </div>
            </div>
          `;
        }).join('')}
      </div>

      <!-- Match History Section -->
      <div style="margin-top: var(--space-lg); margin-bottom: var(--space-xs);">
        <span class="label-upper">MATCH HISTORY</span>
      </div>

      <div class="card" style="padding: 12px;">
        ${completedMatches.length === 0 ? `
          <div style="text-align: center; padding: 14px; color: var(--muted); font-size: 0.85rem;">
            No completed matches yet. Results and Elo progression appear here after confirmation.
          </div>
        ` : `
          <div style="display: flex; flex-direction: column; gap: 8px;">
            ${completedMatches.map((m) => {
              const iWon = m.reported_winner_id === user?.id;
              const change = m.my_rating_change;
              const deltaStr = change !== null && change !== undefined
                ? `${change > 0 ? '+' : ''}${change} Elo`
                : (m.rating_delta ? `${iWon ? '+' : '-'}${m.rating_delta} Elo` : 'Recorded');

              return `
                <div style="display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; background-color: var(--bg); border-radius: var(--radius-sm); border: 1px solid var(--outline-subtle);">
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <span class="skill-badge ${iWon ? 'result-win' : 'result-loss'}" style="font-size: 0.65rem;">
                      ${iWon ? 'WIN' : 'LOSS'}
                    </span>
                    <div>
                      <strong style="font-size: 0.85rem;">vs ${esc(m.opponent_name)}</strong>
                      <div style="font-size: 0.7rem; color: var(--muted); text-transform: capitalize;">
                        ${esc(m.sport)} · ${esc(m.venue)}
                      </div>
                    </div>
                  </div>
                  <div style="font-family: var(--font-heading); font-size: 0.85rem; font-weight: 700; white-space: nowrap; flex-shrink: 0; margin-left: 8px; color: ${iWon ? 'var(--accent-pressed)' : 'var(--error)'};">
                    ${deltaStr}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>

      ${!isGuest ? `<div id="my-bookings-mount"></div>` : ''}

      <!-- App & Session Info -->
      <div class="card" style="margin-top: var(--space-lg); border-style: dashed; padding: 14px;">
        <span class="label-upper">SESSION & SECURITY</span>
        <p class="text-muted" style="font-size: 0.8rem; margin-top: 4px; line-height: 1.4;">
          ${isGuest
            ? 'Guests can browse open games. Phone numbers are never shown to other players.'
            : isDemoMode()
              ? 'Demo session: signed in with demo OTP. Your data is stored only in this browser.'
              : 'Signed in with single-use phone OTP. Your phone number is never shown to other players.'}
        </p>
        ${!isGuest ? `<button id="btn-delete-account" class="link-btn" type="button" style="margin-top: 10px; font-size: 0.8rem; color: var(--error);">Delete my account</button>` : ''}
      </div>

      ${isDemoMode() ? `
        <div class="card demo-tools-card">
          <span class="label-upper">DEMO TOOLS</span>
          <p class="text-muted" style="font-size: 0.8rem; margin: 4px 0 12px; line-height: 1.4;">
            Tip: open APEX in a second browser tab and sign in as another number to play both sides of a match.
          </p>
          <div class="btn-row">
            ${!isGuest ? `<button id="btn-demo-switch" class="btn-pill btn-sm" type="button">Switch player (this tab)</button>` : ''}
            <button id="btn-demo-seed" class="btn-pill btn-outline btn-sm" type="button">Load sample games</button>
            <button id="btn-demo-reset" class="btn-pill btn-outline btn-sm danger-outline" type="button">Reset demo data</button>
          </div>
        </div>
      ` : ''}
    </section>
  `;

  // Attach handlers
  container.querySelector('#btn-profile-login')?.addEventListener('click', () => {
    showLoginSheet({
      onComplete: () => renderProfileView(container),
      pendingActionDesc: 'manage your profile'
    });
  });

  container.querySelector('#btn-banner-complete')?.addEventListener('click', () => {
    showProfileSetup({
      onComplete: () => renderProfileView(container)
    });
  });

  container.querySelector('#btn-profile-edit')?.addEventListener('click', () => {
    showProfileSetup({
      onComplete: () => renderProfileView(container)
    });
  });

  container.querySelector('#btn-profile-edit-sports')?.addEventListener('click', () => {
    showProfileSetup({
      initialStep: 2,
      onComplete: () => renderProfileView(container)
    });
  });

  renderMyBookings(container.querySelector('#my-bookings-mount'));

  container.querySelector('#btn-demo-switch')?.addEventListener('click', async () => {
    await switchPlayer();
    renderProfileView(container);
    showLoginSheet({
      onComplete: () => renderProfileView(container),
      pendingActionDesc: 'play as another player in this tab'
    });
  });

  container.querySelector('#btn-demo-seed')?.addEventListener('click', async () => {
    const { loadSampleGames } = await import('../demo-seed.js');
    const added = loadSampleGames();
    showToast(added ? `Loaded ${added} sample games. Check Home!` : 'Sample games already loaded');
  });

  container.querySelector('#btn-demo-reset')?.addEventListener('click', async () => {
    if (!confirm('Erase all demo data in this browser (players, posts, matches, chats)?')) return;
    const { resetDemoData } = await import('../demo-seed.js');
    await signOut();
    resetDemoData();
    showToast('Demo data reset');
    window.location.hash = '#/';
  });

  container.querySelector('#btn-delete-account')?.addEventListener('click', () => showDeleteAccountSheet(container));

  container.querySelector('#btn-signout')?.addEventListener('click', async () => {
    await signOut();
    renderProfileView(container);
  });
}

/**
 * Account deletion: explains what happens, requires typing DELETE, and only
 * reports success after the server confirmed it (see services/safety.js).
 */
function showDeleteAccountSheet(container) {
  let host = document.getElementById('delete-account-container');
  if (!host) {
    host = document.createElement('div');
    host.id = 'delete-account-container';
    document.body.appendChild(host);
  }
  const close = () => (host.innerHTML = '');
  host.innerHTML = `
    <div class="modal-backdrop visible" id="del-backdrop"></div>
    <div class="modal-dialog visible" role="dialog" aria-modal="true" aria-labelledby="del-title">
      <div class="sheet-header">
        <div>
          <span class="label-upper" style="color: var(--error);">PERMANENT</span>
          <h2 id="del-title" style="font-size: 1.25rem; margin-top: 2px;">Delete your account?</h2>
        </div>
        <button class="sheet-close-btn" id="del-close" type="button" aria-label="Close">${icons.close}</button>
      </div>
      <ul class="text-muted" style="font-size: 0.82rem; line-height: 1.5; margin: 12px 0 0 18px;">
        <li>Your open games, requests, active matches and upcoming turf bookings are cancelled. Opponents are told.</li>
        <li>Your name, phone number, age, photo and sports are erased.</li>
        <li>You're signed out on every device. Your phone number can be used to sign up again as a new player.</li>
        <li>Past results stay on your opponents' history as "Deleted player".</li>
      </ul>
      <label class="input-group" style="margin-top: 14px; display: block;">
        <span class="label-upper">Type DELETE to confirm</span>
        <input id="del-confirm" class="text-input" autocomplete="off" autocapitalize="characters" style="margin-top: 6px; width: 100%;">
      </label>
      <span class="inline-error" id="del-error" style="display: block; margin-top: 8px;"></span>
      <button type="button" class="btn-pill btn-block" id="del-go" disabled style="margin-top: 12px; background: var(--error); color: #fff;">Delete my account</button>
    </div>`;
  const input = host.querySelector('#del-confirm');
  const go = host.querySelector('#del-go');
  host.querySelector('#del-backdrop').addEventListener('click', close);
  host.querySelector('#del-close').addEventListener('click', close);
  input.addEventListener('input', () => (go.disabled = input.value.trim() !== 'DELETE'));
  input.focus();
  go.addEventListener('click', async () => {
    go.disabled = true;
    go.textContent = 'Deleting…';
    host.querySelector('#del-error').textContent = '';
    try {
      const { deleteAccount } = await import('../services/safety.js');
      await deleteAccount(input.value.trim());
      close();
      showToast('Your account has been deleted');
      window.location.hash = '#/';
      renderProfileView(container);
    } catch (err) {
      host.querySelector('#del-error').textContent = err.message || 'Could not delete your account.';
      go.disabled = input.value.trim() !== 'DELETE';
      go.textContent = 'Delete my account';
    }
  });
}
