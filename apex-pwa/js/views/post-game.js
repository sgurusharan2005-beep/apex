/**
 * APEX Post a Game Modal & Form
 * 
 * 4 Core Fields:
 * 1. SPORT (one of the 6 shared sports)
 * 2. SKILL level wanted (Beginner / Intermediate / Advanced)
 * 3. PLACE (location or venue)
 * 4. TIME (date + time slot)
 * + Optional short note (max 140 chars)
 * One "Post Game" button
 */

import { icons } from '../icons.js';
import { esc, localDateStr } from '../components.js';
import { getAllSports, TIME_SLOTS } from '../sports.js';
import { getCurrentUser, getCurrentProfile, calculateProfileCompletion } from '../auth.js';
import { showLoginSheet } from '../auth/login-sheet.js';
import { showProfileSetup } from '../auth/profile-setup.js';
import { createPost } from '../services/posts.js';
import { showAddSportPrompt } from './add-sport-prompt.js';

let activeModal = null;

/**
 * Open the Post a Game modal
 */
export async function showPostGameModal({ initialSport = null, onComplete = null, initialPlace = '', initialDate = '', initialHour = null } = {}) {
  // Opened from the header or "+" button on a sport page: keep that sport
  initialSport = initialSport || window.location.hash.match(/^#\/sport\/([a-z]+)/)?.[1] || null;
  const prefill = { initialPlace, initialDate, initialHour };
  // Check auth
  const user = await getCurrentUser();
  if (!user) {
    showLoginSheet({
      pendingActionDesc: 'post a game',
      onComplete: () => showPostGameModal({ initialSport, onComplete, ...prefill })
    });
    return;
  }

  // Check 100% profile completion (force refresh so newly added sports are reflected)
  const profile = await getCurrentProfile(true);
  if (calculateProfileCompletion(profile) < 100) {
    showProfileSetup({
      onComplete: () => showPostGameModal({ initialSport, onComplete, ...prefill })
    });
    return;
  }

  let $container = document.getElementById('post-game-modal-container');
  if (!$container) {
    $container = document.createElement('div');
    $container.id = 'post-game-modal-container';
    document.body.appendChild($container);
  }

  const profileSports = Array.isArray(profile?.sports_experience) ? profile.sports_experience.map((e) => e.sport) : [];
  renderModal($container, initialSport, onComplete, profileSports, prefill);
}

/**
 * Close the modal
 */
export function hidePostGameModal() {
  const $container = document.getElementById('post-game-modal-container');
  if ($container) {
    $container.innerHTML = '';
  }
}

/**
 * Render the modal dialog
 */
function renderModal(container, initialSport, onComplete, profileSports = [], prefill = {}) {
  const sports = getAllSports();
  const todayStr = localDateStr();

  const popularPlaces = ['Guindy', 'Adyar', 'T. Nagar', 'Velachery', 'Anna Nagar'];
  const timeSlots = TIME_SLOTS;

  let selectedSport = initialSport || profileSports[0] || 'badminton';
  const missing = (id) => profileSports.length > 0 && !profileSports.includes(id);
  let selectedSkill = 'intermediate';
  // Default to the next slot that hasn't started yet today
  const hour = new Date().getHours();
  const slotHour = Number.isFinite(prefill.initialHour) ? prefill.initialHour : hour;
  let selectedSlot = (slotHour < 9 ? timeSlots[0] : slotHour < 17 ? timeSlots[1] : slotHour < 20 ? timeSlots[2] : timeSlots[3]).id;
  if (!Number.isFinite(prefill.initialHour)) {
    selectedSlot = (hour < 6 ? timeSlots[0] : hour < 14 ? timeSlots[1] : hour < 17 ? timeSlots[2] : timeSlots[3]).id;
  }
  const dateValue = prefill.initialDate && prefill.initialDate >= todayStr ? prefill.initialDate : todayStr;

  container.innerHTML = `
    <div class="modal-backdrop visible" id="post-modal-backdrop"></div>
    <div class="modal-dialog visible" role="dialog" aria-modal="true" aria-labelledby="post-modal-title">
      
      <div class="sheet-header" style="margin-bottom: var(--space-md);">
        <div>
          <span class="label-upper" style="color: var(--accent-pressed);">NEW MATCHMAKING</span>
          <h2 id="post-modal-title" style="font-size: 1.35rem; margin-top: 2px;">Post a Game</h2>
          <p class="text-muted" style="font-size: 0.85rem; margin-top: 2px;">
            Find a 1v1 partner nearby for your sport and skill.
          </p>
        </div>
        <button class="sheet-close-btn" id="btn-close-post-modal" aria-label="Close modal">
          ${icons.close}
        </button>
      </div>

      <form id="post-game-form" novalidate style="display: flex; flex-direction: column; gap: 14px;">
        
        <!-- 1. SPORT -->
        <div class="input-group">
          <label class="label-upper">1. SPORT</label>
          <div class="pill-radio-group" id="sport-selector-group">
            ${sports.map((s) => `
              <button
                type="button"
                class="pill-radio ${s.id === selectedSport ? 'active' : ''}"
                data-sport="${esc(s.id)}"
              >
                ${esc(s.name)}
              </button>
            `).join('')}
          </div>
          <div class="result-box action" id="post-missing-sport">
            <p style="font-size: 0.82rem; margin-bottom: 8px;"></p>
            <button type="button" class="btn-pill btn-sm btn-accent">Add to my profile</button>
          </div>
        </div>

        <!-- 2. SKILL LEVEL WANTED -->
        <div class="input-group">
          <label class="label-upper">2. SKILL LEVEL WANTED</label>
          <div class="pill-radio-group" id="skill-selector-group">
            <button type="button" class="pill-radio" data-skill="beginner">Beginner</button>
            <button type="button" class="pill-radio active" data-skill="intermediate">Intermediate</button>
            <button type="button" class="pill-radio" data-skill="advanced">Advanced</button>
          </div>
        </div>

        <!-- 3. PLACE -->
        <div class="input-group">
          <label for="input-post-place" class="label-upper">3. PLACE / VENUE</label>
          <input
            type="text"
            id="input-post-place"
            class="text-input"
            placeholder="e.g. Adyar Turf or Guindy Club"
            value="${esc(prefill.initialPlace || '')}"
            required
            autocomplete="off"
          />
          <div style="display: flex; gap: 6px; flex-wrap: wrap; margin-top: 4px;">
            ${popularPlaces.map((pl) => `
              <button type="button" class="place-chip" data-place="${esc(pl)}">${esc(pl)}</button>
            `).join('')}
          </div>
        </div>

        <!-- 4. TIME (Date + Time Slot) -->
        <div class="input-group">
          <label class="label-upper">4. TIME & DATE</label>
          <div class="date-slot-row">
            <input
              type="date"
              id="input-post-date"
              class="text-input"
              style="padding: 10px 12px; font-size: 0.9rem;"
              min="${todayStr}"
              value="${dateValue}"
              required
            />
            <div style="flex: 1;">
              <select id="select-post-slot" class="text-input" style="width: 100%; padding: 10px 12px; font-size: 0.88rem;">
                ${timeSlots.map((ts) => `
                  <option value="${esc(ts.id)}" ${ts.id === selectedSlot ? 'selected' : ''}>${esc(ts.label)}</option>
                `).join('')}
              </select>
            </div>
          </div>
        </div>

        <!-- Optional Short Note -->
        <div class="input-group">
          <label for="input-post-note" class="label-upper">OPTIONAL NOTE (MAX 140 CHARS)</label>
          <input
            type="text"
            id="input-post-note"
            class="text-input"
            maxlength="140"
            placeholder="e.g. Casual singles, bringing my own balls"
          />
        </div>

        <span class="inline-error" id="post-form-error" style="display: block;"></span>

        <button type="submit" id="btn-submit-post" class="btn-pill btn-block" style="margin-top: 8px;">
          <span>Post Game</span>
          ${icons.check}
        </button>
      </form>
    </div>
  `;

  // Attach backdrop & close buttons
  container.querySelector('#post-modal-backdrop')?.addEventListener('click', hidePostGameModal);
  container.querySelector('#btn-close-post-modal')?.addEventListener('click', hidePostGameModal);

  const missingBox = container.querySelector('#post-missing-sport');
  const askToAddSport = () => {
    const sport = selectedSport;
    hidePostGameModal();
    showAddSportPrompt(sport, {
      onAdded: () => {
        window.location.hash = `#/sport/${sport}`;
        showPostGameModal({ initialSport: sport, onComplete, ...prefill });
      }
    });
  };
  const showMissing = () => {
    missingBox.style.display = missing(selectedSport) ? '' : 'none';
    const name = sports.find((s) => s.id === selectedSport)?.name || selectedSport;
    missingBox.querySelector('p').textContent = `You haven't added ${name} to your profile yet.`;
  };
  missingBox.querySelector('button').addEventListener('click', askToAddSport);
  showMissing();

  // Sport selector buttons
  container.querySelectorAll('#sport-selector-group .pill-radio').forEach((btn) => {
    btn.addEventListener('click', () => {
      container.querySelectorAll('#sport-selector-group .pill-radio').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      selectedSport = btn.getAttribute('data-sport');
      showMissing();
    });
  });

  // Skill selector buttons
  container.querySelectorAll('#skill-selector-group .pill-radio').forEach((btn) => {
    btn.addEventListener('click', () => {
      container.querySelectorAll('#skill-selector-group .pill-radio').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      selectedSkill = btn.getAttribute('data-skill');
    });
  });

  // Quick place chips
  const placeInput = container.querySelector('#input-post-place');
  container.querySelectorAll('.place-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      placeInput.value = chip.getAttribute('data-place');
      placeInput.focus();
    });
  });

  // Form submit
  const form = container.querySelector('#post-game-form');
  const errorEl = container.querySelector('#post-form-error');
  const submitBtn = container.querySelector('#btn-submit-post');
  const dateInput = container.querySelector('#input-post-date');
  const slotSelect = container.querySelector('#select-post-slot');
  const noteInput = container.querySelector('#input-post-note');

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.textContent = '';
    if (missing(selectedSport)) return askToAddSport();

    const placeVal = placeInput.value.trim();
    if (!placeVal || placeVal.length < 2) {
      errorEl.textContent = 'Please enter a valid place or court name.';
      placeInput.focus();
      return;
    }

    const dateVal = dateInput.value;
    if (!dateVal) {
      errorEl.textContent = 'Please select a date.';
      dateInput.focus();
      return;
    }

    submitBtn.disabled = true;
    submitBtn.innerHTML = `<span>Posting...</span>`;

    try {
      await createPost({
        sport: selectedSport,
        skill_level: selectedSkill,
        place: placeVal,
        scheduled_date: dateVal,
        time_slot: slotSelect.value,
        note: noteInput.value.trim()
      });

      hidePostGameModal();
      if (typeof onComplete === 'function') {
        onComplete();
      } else {
        window.location.hash = `#/sport/${selectedSport}`;
      }
    } catch (err) {
      errorEl.textContent = err.message || 'Failed to create post. Please try again.';
      submitBtn.disabled = false;
      submitBtn.innerHTML = `<span>Post Game</span> ${icons.check}`;
    }
  });
}
