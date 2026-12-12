/**
 * "Add this sport first" prompt. Shown when a player tries to post or request
 * a sport that isn't in their profile; takes them to Profile → Experience with
 * that sport already selected.
 */

import { icons } from '../icons.js';
import { esc } from '../components.js';
import { getSportById } from '../sports.js';
import { getCurrentProfile } from '../auth.js';
import { showProfileSetup } from '../auth/profile-setup.js';

const ID = 'add-sport-prompt';

const hasSport = (profile, sportId) => (profile?.sports_experience || []).some((e) => e.sport === sportId);

export function showAddSportPrompt(sportId, { onAdded = null } = {}) {
  const name = getSportById(sportId)?.name || sportId;
  document.getElementById(ID)?.remove();

  const wrap = document.createElement('div');
  wrap.id = ID;
  wrap.innerHTML = `
    <div class="modal-backdrop visible" data-close></div>
    <div class="modal-dialog visible" role="alertdialog" aria-modal="true" aria-labelledby="add-sport-title">
      <div class="sheet-header" style="margin-bottom: var(--space-md);">
        <div>
          <span class="label-upper" style="color: var(--accent-pressed);">ONE STEP FIRST</span>
          <h2 id="add-sport-title" style="font-size: 1.25rem; margin-top: 2px;">Add ${esc(name)} to your profile</h2>
          <p class="text-muted" style="font-size: 0.85rem; margin-top: 4px;">
            You haven't added ${esc(name)} yet. Tell us your level so we can set your starting rating.
          </p>
        </div>
        <button type="button" class="sheet-close-btn" data-close aria-label="Close">${icons.close}</button>
      </div>
      <button type="button" class="btn-pill btn-block" id="btn-add-sport">
        <span>Add ${esc(name)} experience</span> ${icons.chevronRight}
      </button>
      <button type="button" class="btn-pill btn-outline btn-block btn-sm" data-close style="margin-top: 8px;">Not now</button>
    </div>`;
  document.body.appendChild(wrap);

  const close = () => wrap.remove();
  wrap.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', close));
  wrap.querySelector('#btn-add-sport').addEventListener('click', () => {
    close();
    window.location.hash = '#/profile';
    showProfileSetup({
      initialStep: 2,
      focusSport: sportId,
      onComplete: async () => {
        if (hasSport(await getCurrentProfile(true), sportId) && onAdded) onAdded();
      }
    });
  });
  wrap.querySelector('#btn-add-sport').focus();
}

/** Handle a service error; returns true if it was a missing-sport error. */
export function handleMissingSport(err) {
  if (err?.code !== 'SPORT_NOT_ADDED') return false;
  showAddSportPrompt(err.sport, { onAdded: () => { window.location.hash = `#/sport/${err.sport}`; } });
  return true;
}
