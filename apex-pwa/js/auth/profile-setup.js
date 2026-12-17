/**
 * APEX Mandatory Profile Setup Wizard (100% Completion Required)
 * 
 * - Circular SVG Progress Wheel (Microsoft-style completion ring)
 * - 4 Steps (25% each): NAME, AGE, EXPERIENCE, PHOTO
 * - Resumes at last incomplete step
 * - Client-side image canvas crop & compression (< 1 MB)
 * - Real-time save to Supabase upon each step completion
 * - Returns user straight to their initial action upon 100% completion
 */

import { icons } from '../icons.js';
import { isProfileLocked } from '../profile-locks.js';
import { esc, renderCheckMark, renderProgressRing } from '../components.js';
import { getAllSports } from '../sports.js';
import {
  MIN_AGE,
  getCurrentProfile,
  saveProfileStep,
  calculateProfileCompletion,
  getNextIncompleteStep,
  uploadAvatarBlob
} from '../auth.js';

let pendingAction = null;
let currentStep = 0;
let userDraft = null;
let focusedSport = null;

/**
 * Show the modal profile setup wizard
 */
export async function showProfileSetup({ onComplete = null, initialStep = null, focusSport = null } = {}) {
  pendingAction = onComplete;
  focusedSport = focusSport;
  userDraft = (await getCurrentProfile(true)) || {};
  const nextIncomplete = getNextIncompleteStep(userDraft);
  currentStep =
    Number.isInteger(initialStep) && initialStep >= 0 && initialStep <= 4
      ? initialStep
      : nextIncomplete;

  let $container = document.getElementById('profile-setup-container');
  if (!$container) {
    $container = document.createElement('div');
    $container.id = 'profile-setup-container';
    document.body.appendChild($container);
  }

  renderWizard($container);
}

/**
 * Dismiss profile setup
 */
export function hideProfileSetup() {
  const $container = document.getElementById('profile-setup-container');
  if ($container) {
    $container.innerHTML = '';
  }
}

/**
 * Render the overall wizard frame + active step
 */
function renderWizard(container) {
  const percent = calculateProfileCompletion(userDraft);
  const is100 = percent >= 100;

  container.innerHTML = `
    <div class="modal-backdrop visible" id="profile-setup-backdrop"></div>
    <div class="modal-dialog visible" role="dialog" aria-modal="true" aria-labelledby="wizard-step-title">
      ${is100 ? `<button class="sheet-close-btn wizard-close" id="btn-close-setup" type="button" aria-label="Close">${icons.close}</button>` : ''}
      
      <!-- Top Header & Progress Ring -->
      <div class="setup-header">
        ${renderProgressRing({ percent })}

        <div style="text-align: center; margin-top: 6px;">
          <span class="label-upper" style="color: var(--accent-pressed);">MANDATORY SETUP</span>
          <h2 style="font-size: 1.25rem;">Complete Your Profile</h2>
          <p class="text-muted" style="font-size: 0.8rem; margin-top: 2px;">
            100% completion unlocks 1v1 matching, posting and opponent chat.
          </p>
        </div>

        <!-- 4 Step Checklist (tap a completed step to edit it) -->
        <div class="setup-checklist" role="tablist" aria-label="Profile steps">
          ${[
            ['Name', userDraft.full_name && userDraft.full_name.trim().length >= 2],
            ['Age', userDraft.age && Number(userDraft.age) >= MIN_AGE],
            ['Experience', Array.isArray(userDraft.sports_experience) && userDraft.sports_experience.length > 0],
            ['Photo', userDraft.photo_url && userDraft.photo_url.trim().length > 0]
          ].map(([label, done], i) => `
            <button type="button" class="checklist-item ${done ? 'done' : ''} ${currentStep === i ? 'current' : ''}"
              data-step="${i}" ${done || i === getNextIncompleteStep(userDraft) ? '' : 'disabled'}
              aria-label="${label}${done ? ' (done, tap to edit)' : ''}">
              <span class="check-icon">${done ? icons.check : i + 1}</span>
              <span>${label}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <!-- Step Content Box -->
      <div class="wizard-step-body" id="wizard-step-body">
        <!-- Rendered dynamically -->
      </div>

      <!-- Footer Buttons -->
      <div class="wizard-footer" id="wizard-footer">
        ${is100 && currentStep < 4 ? `
          <button id="btn-finish-setup" class="btn-pill btn-accent btn-block">
            <span>Finish & Return</span>
            ${icons.check}
          </button>
        ` : ''}
      </div>
    </div>
  `;

  // Jump to a step from the checklist
  container.querySelectorAll('.checklist-item[data-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      currentStep = Number(btn.getAttribute('data-step'));
      renderWizard(container);
    });
  });
  container.querySelector('#btn-close-setup')?.addEventListener('click', () => {
    hideProfileSetup();
    if (typeof pendingAction === 'function') pendingAction();
  });

  // Attach finish handler if at 100%
  if (is100 && currentStep < 4) {
    container.querySelector('#btn-finish-setup')?.addEventListener('click', () => {
      hideProfileSetup();
      if (typeof pendingAction === 'function') {
        pendingAction();
      }
    });
  }

  // Render active step
  const stepContainer = container.querySelector('#wizard-step-body');
  if (currentStep === 0) renderStepName(stepContainer, container);
  else if (currentStep === 1) renderStepAge(stepContainer, container);
  else if (currentStep === 2) renderStepExperience(stepContainer, container);
  else if (currentStep === 3) renderStepPhoto(stepContainer, container);
  else renderStepSummary(stepContainer, container);
}

/**
 * Step 1: NAME (2 to 40 characters)
 */
function renderStepName(stepContainer, rootContainer) {
  stepContainer.innerHTML = `
    <div class="card" style="margin-top: 12px;">
      <span class="label-upper">STEP 1 OF 4</span>
      <h3 id="wizard-step-title" style="margin: 4px 0 8px;">What's your full name?</h3>
      <p class="text-muted" style="font-size: 0.85rem; margin-bottom: 16px;">
        This is displayed to opponents when matching and in chat.
      </p>

      <form id="step-name-form" novalidate>
        <div class="input-group">
          <label for="input-fullname" class="label-upper">Full Name (2–40 chars)</label>
          <input
            type="text"
            id="input-fullname"
            class="text-input"
            maxlength="40"
            minlength="2"
            placeholder="e.g. Arjun Reddy"
            value="${esc(userDraft.full_name || '')}"
            ${isProfileLocked(userDraft) ? 'readonly aria-describedby="name-lock-note"' : ''}
            autocomplete="name"
            required
          />
          <span class="inline-error" id="name-error"></span>
          ${isProfileLocked(userDraft) ? '<p class="text-muted" id="name-lock-note" style="font-size: 0.75rem;">Locked after setup so opponents always recognise you.</p>' : ''}
        </div>

        <button type="submit" class="btn-pill btn-block" style="margin-top: 20px;">
          <span>Save & Next</span>
          ${icons.chevronRight}
        </button>
      </form>
    </div>
  `;

  const form = stepContainer.querySelector('#step-name-form');
  const input = stepContainer.querySelector('#input-fullname');
  const errorEl = stepContainer.querySelector('#name-error');

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = input.value.trim();
    if (val.length < 2 || val.length > 40) {
      errorEl.textContent = 'Name must be between 2 and 40 characters.';
      input.focus();
      return;
    }

    try {
      userDraft = await saveProfileStep({ full_name: val });
      currentStep = getNextIncompleteStep(userDraft);
      renderWizard(rootContainer);
    } catch (err) {
      errorEl.textContent = 'Failed to save name. Please try again.';
    }
  });

  setTimeout(() => input?.focus(), 150);
}

/**
 * Step 2: AGE (>= 18)
 */
function renderStepAge(stepContainer, rootContainer) {
  stepContainer.innerHTML = `
    <div class="card" style="margin-top: 12px;">
      <span class="label-upper">STEP 2 OF 4</span>
      <h3 id="wizard-step-title" style="margin: 4px 0 8px;">What is your age?</h3>
      <p class="text-muted" style="font-size: 0.85rem; margin-bottom: 16px;">
        All players on APEX must be at least ${MIN_AGE} years of age.
      </p>

      <form id="step-age-form" novalidate>
        <div class="input-group">
          <label for="input-age" class="label-upper">Age (Years)</label>
          <input
            type="number"
            id="input-age"
            class="text-input"
            min="${MIN_AGE}"
            max="120"
            placeholder="e.g. 24"
            value="${userDraft.age || ''}"
            ${isProfileLocked(userDraft) ? 'readonly' : ''}
            required
          />
          <span class="inline-error" id="age-error"></span>
          ${isProfileLocked(userDraft) ? '<p class="text-muted" style="font-size: 0.75rem;">Locked after setup.</p>' : ''}
        </div>

        <button type="submit" class="btn-pill btn-block" style="margin-top: 20px;">
          <span>Save & Next</span>
          ${icons.chevronRight}
        </button>
      </form>
    </div>
  `;

  const form = stepContainer.querySelector('#step-age-form');
  const input = stepContainer.querySelector('#input-age');
  const errorEl = stepContainer.querySelector('#age-error');

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = parseInt(input.value, 10);
    if (isNaN(val) || val < MIN_AGE || val > 120) {
      errorEl.textContent = val > 120 ? 'Please enter a valid age.' : `You must be at least ${MIN_AGE} years old to join APEX.`;
      input.focus();
      return;
    }

    try {
      userDraft = await saveProfileStep({ age: val });
      currentStep = getNextIncompleteStep(userDraft);
      renderWizard(rootContainer);
    } catch (err) {
      errorEl.textContent = 'Failed to save age. Please try again.';
    }
  });

  setTimeout(() => input?.focus(), 150);
}

/**
 * Step 3: EXPERIENCE (pick sports, level & years)
 */
function renderStepExperience(stepContainer, rootContainer) {
  const allSports = getAllSports();
  const existingExp = userDraft.sports_experience || [];

  // Working copy of selections: map of sportId -> { level, years }
  const selectedMap = new Map();
  existingExp.forEach((item) => {
    selectedMap.set(item.sport, {
      level: item.level || 'intermediate',
      years: item.years || '1-3'
    });
  });

  const lockedSports = new Set(isProfileLocked(userDraft) ? existingExp.map((e) => e.sport) : []);

  // Arrived from "Add this sport": pre-select it
  if (focusedSport && !selectedMap.has(focusedSport)) {
    selectedMap.set(focusedSport, { level: 'intermediate', years: '1-3' });
  }

  function renderSportsList() {
    return allSports.map((sport) => {
      const isSelected = selectedMap.has(sport.id);
      const conf = selectedMap.get(sport.id) || { level: 'intermediate', years: '1-3' };

      return `
        <div class="exp-sport-item card ${isSelected ? 'selected' : ''}" data-sport="${esc(sport.id)}" style="margin-bottom: 10px; padding: 12px;">
          <div style="display: flex; align-items: center; justify-content: space-between; cursor: pointer;" class="exp-toggle-row">
            <div style="display: flex; align-items: center; gap: 10px;">
              <span style="display: flex;">${sport.icon}</span>
              <div>
                <strong>${esc(sport.name)}</strong>
                <div style="font-size: 0.72rem; color: var(--muted);">${esc(sport.format)}</div>
              </div>
            </div>
            <div class="check-box-pill ${isSelected ? 'active' : ''}">
              ${isSelected ? icons.check : icons.plus}
            </div>
          </div>

          <!-- Configuration drawer shown when sport is selected -->
          ${isSelected ? `
            <div class="exp-config-drawer" style="margin-top: 12px; padding-top: 12px; border-top: 1px dashed var(--outline-subtle);">
              <div style="margin-bottom: 8px;">
                <span class="label-upper">Skill Level</span>
                <div class="pill-radio-group">
                  ${['beginner', 'intermediate', 'advanced'].map((lvl) => `
                    <button type="button" class="pill-radio ${conf.level === lvl ? 'active' : ''}" data-action="set-level" data-sport="${esc(sport.id)}" data-val="${lvl}">
                      ${lvl.charAt(0).toUpperCase() + lvl.slice(1)}
                    </button>
                  `).join('')}
                </div>
              </div>

              <div>
                <span class="label-upper">Years Played</span>
                <div class="pill-radio-group">
                  ${[
                    { id: 'under_1', label: '< 1 yr' },
                    { id: '1-3', label: '1–3 yrs' },
                    { id: '3-5', label: '3–5 yrs' },
                    { id: '5_plus', label: '5+ yrs' }
                  ].map((yr) => `
                    <button type="button" class="pill-radio ${conf.years === yr.id ? 'active' : ''}" data-action="set-years" data-sport="${esc(sport.id)}" data-val="${yr.id}">
                      ${yr.label}
                    </button>
                  `).join('')}
                </div>
              </div>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');
  }

  stepContainer.innerHTML = `
    <div style="margin-top: 12px;">
      <span class="label-upper">STEP 3 OF 4</span>
      <h3 id="wizard-step-title" style="margin: 4px 0 8px;">Sports & Experience</h3>
      <p class="text-muted" style="font-size: 0.85rem; margin-bottom: 12px;">
        Pick the sports you play and your skill level. This seeds your starting Elo rating.
      </p>

      <div id="sports-exp-list">
        ${renderSportsList()}
      </div>

      <span class="inline-error" id="exp-error" style="display: block; margin: 8px 0;"></span>

      <button id="btn-save-exp" class="btn-pill btn-block" style="margin-top: 12px;">
        <span>Save Experience</span>
        ${icons.chevronRight}
      </button>
    </div>
  `;

  const listContainer = stepContainer.querySelector('#sports-exp-list');
  const errorEl = stepContainer.querySelector('#exp-error');
  const saveBtn = stepContainer.querySelector('#btn-save-exp');

  function attachListListeners() {
    listContainer.querySelectorAll('.exp-toggle-row').forEach((row) => {
      row.addEventListener('click', () => {
        const parent = row.closest('.exp-sport-item');
        const sportId = parent.getAttribute('data-sport');
        if (lockedSports.has(sportId)) {
          errorEl.textContent = "You can't remove a sport after setup. You can still change your level.";
          return;
        }
        if (selectedMap.has(sportId)) {
          selectedMap.delete(sportId);
        } else {
          selectedMap.set(sportId, { level: 'intermediate', years: '1-3' });
        }
        listContainer.innerHTML = renderSportsList();
        attachListListeners();
      });
    });

    listContainer.querySelectorAll('[data-action="set-level"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sport = btn.getAttribute('data-sport');
        const val = btn.getAttribute('data-val');
        const curr = selectedMap.get(sport) || {};
        selectedMap.set(sport, { ...curr, level: val });
        listContainer.innerHTML = renderSportsList();
        attachListListeners();
      });
    });

    listContainer.querySelectorAll('[data-action="set-years"]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const sport = btn.getAttribute('data-sport');
        const val = btn.getAttribute('data-val');
        const curr = selectedMap.get(sport) || {};
        selectedMap.set(sport, { ...curr, years: val });
        listContainer.innerHTML = renderSportsList();
        attachListListeners();
      });
    });
  }

  attachListListeners();
  if (focusedSport) {
    setTimeout(() => listContainer.querySelector(`[data-sport="${focusedSport}"]`)?.scrollIntoView({ block: 'center' }), 60);
  }

  saveBtn?.addEventListener('click', async () => {
    if (selectedMap.size === 0) {
      errorEl.textContent = 'Please select at least one sport to proceed.';
      return;
    }

    const payload = [];
    selectedMap.forEach((val, sport) => {
      payload.push({ sport, level: val.level, years: val.years });
    });

    saveBtn.disabled = true;
    saveBtn.innerHTML = `<span>Saving...</span>`;

    try {
      userDraft = await saveProfileStep({ sports_experience: payload });
      currentStep = getNextIncompleteStep(userDraft);
      renderWizard(rootContainer);
    } catch (err) {
      errorEl.textContent = 'Failed to save sports experience. Please try again.';
      saveBtn.disabled = false;
      saveBtn.innerHTML = `<span>Save Experience</span> ${icons.chevronRight}`;
    }
  });
}

/**
 * Step 4: PHOTO (Upload, Square crop preview, Compress < 1 MB)
 */
function renderStepPhoto(stepContainer, rootContainer) {
  stepContainer.innerHTML = `
    <div class="card" style="margin-top: 12px; text-align: center;">
      <span class="label-upper">STEP 4 OF 4</span>
      <h3 id="wizard-step-title" style="margin: 4px 0 8px;">Upload Profile Photo</h3>
      <p class="text-muted" style="font-size: 0.85rem; margin-bottom: 16px;">
        Upload a clear photo of yourself. Opponents recognize you at the court using this.
      </p>

      <!-- Square Crop Preview Canvas Container -->
      <div class="crop-preview-wrap" style="margin: 0 auto 16px;">
        <canvas id="crop-canvas" width="280" height="280" class="crop-canvas"></canvas>
        <div id="crop-placeholder" class="crop-placeholder">
          ${icons.profile}
          <span style="font-size: 0.8rem; color: var(--muted); margin-top: 6px;">Tap below to choose photo</span>
        </div>
      </div>

      <!-- File Input (Gallery & Camera) -->
      <input
        type="file"
        id="avatar-file-input"
        accept="image/jpeg,image/png,image/webp"
        style="display: none;"
      />

      <div style="display: flex; gap: 8px; justify-content: center;">
        <button type="button" id="btn-select-photo" class="btn-pill btn-outline btn-sm">
          <span>Choose from Gallery / Camera</span>
        </button>
      </div>

      <!-- Upload Progress Bar -->
      <div id="upload-progress-wrap" style="display: none; margin: 16px 0;">
        <div class="progress-bar-track">
          <div id="upload-progress-fill" class="progress-bar-fill" style="width: 0%;"></div>
        </div>
        <span id="upload-progress-text" class="text-muted" style="font-size: 0.75rem; margin-top: 4px; display: block;">Uploading...</span>
      </div>

      <span class="inline-error" id="photo-error" style="display: block; margin-top: 10px;"></span>

      <button id="btn-upload-photo" class="btn-pill btn-block" style="margin-top: 16px; display: none;">
        <span>Upload & Complete</span>
        ${icons.check}
      </button>
    </div>
  `;

  const fileInput = stepContainer.querySelector('#avatar-file-input');
  const selectBtn = stepContainer.querySelector('#btn-select-photo');
  const uploadBtn = stepContainer.querySelector('#btn-upload-photo');
  const canvas = stepContainer.querySelector('#crop-canvas');
  const placeholder = stepContainer.querySelector('#crop-placeholder');
  const errorEl = stepContainer.querySelector('#photo-error');
  const progressWrap = stepContainer.querySelector('#upload-progress-wrap');
  const progressFill = stepContainer.querySelector('#upload-progress-fill');
  const progressText = stepContainer.querySelector('#upload-progress-text');

  let compressedBlob = null;

  // Editing an existing photo: show it in the preview
  if (userDraft.photo_url) {
    const existing = new Image();
    existing.onload = () => {
      const ctx = canvas.getContext('2d');
      ctx.drawImage(existing, 0, 0, canvas.width, canvas.height);
      placeholder.style.display = 'none';
      canvas.style.display = 'block';
    };
    existing.src = userDraft.photo_url;
  }

  selectBtn?.addEventListener('click', () => fileInput?.click());

  fileInput?.addEventListener('change', (e) => {
    errorEl.textContent = '';
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate type
    const validTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!validTypes.includes(file.type)) {
      errorEl.textContent = 'Please choose a valid JPG, PNG, or WebP photo.';
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        // Square center crop logic
        const minDim = Math.min(img.width, img.height);
        const sx = (img.width - minDim) / 2;
        const sy = (img.height - minDim) / 2;

        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, canvas.width, canvas.height);

        // Convert to compressed Blob under 1 MB
        canvas.toBlob((blob) => {
          if (!blob) {
            errorEl.textContent = 'Could not process photo.';
            return;
          }
          compressedBlob = blob;
          placeholder.style.display = 'none';
          canvas.style.display = 'block';
          uploadBtn.style.display = 'inline-flex';
          console.log(`[APEX Photo] Compressed size: ${(blob.size / 1024).toFixed(1)} KB`);
        }, 'image/jpeg', 0.85);
      };
      img.src = event.target.result;
    };
    reader.readAsDataURL(file);
  });

  uploadBtn?.addEventListener('click', async () => {
    if (!compressedBlob) {
      errorEl.textContent = 'Please select a photo first.';
      return;
    }

    uploadBtn.disabled = true;
    selectBtn.disabled = true;
    progressWrap.style.display = 'block';
    errorEl.textContent = '';

    try {
      const photoUrl = await uploadAvatarBlob(compressedBlob, (progress) => {
        progressFill.style.width = `${progress}%`;
        progressText.textContent = `Uploading photo... ${progress}%`;
      });

      // Save photo URL to Supabase profile row
      userDraft = await saveProfileStep({ photo_url: photoUrl });
      currentStep = 4;
      renderWizard(rootContainer);
    } catch (err) {
      errorEl.textContent = err.message || 'Upload failed. Please check network and try again.';
      uploadBtn.disabled = false;
      selectBtn.disabled = false;
      progressWrap.style.display = 'none';
    }
  });
}

/**
 * Summary / Completion Step (100% Achieved)
 */
function renderStepSummary(stepContainer, rootContainer) {
  stepContainer.innerHTML = `
    <div class="card" style="margin-top: 12px; text-align: center; padding: 24px 16px;">
      <div style="display: inline-flex; width: 64px; height: 64px; border-radius: 50%; background-color: var(--accent); border: 2px solid var(--outline); align-items: center; justify-content: center; margin-bottom: 12px;">
        ${icons.check}
      </div>

      <span class="label-upper" style="color: var(--accent-pressed); display: block;">PROFILE 100% COMPLETE</span>
      <h2 style="font-size: 1.35rem; margin-top: 4px;">Welcome to APEX!</h2>
      <p class="text-muted" style="font-size: 0.9rem; margin-top: 6px;">
        Your profile is complete. You can now post games, challenge opponents, and chat in real-time.
      </p>
      <p class="text-muted" style="font-size: 0.78rem; margin-top: 8px;">Tip: tap any step above to edit it.</p>

      <button id="btn-finish-all" class="btn-pill btn-accent btn-block" style="margin-top: 24px;">
        <span>Continue to Game</span>
        ${icons.chevronRight}
      </button>
    </div>
  `;

  stepContainer.querySelector('#btn-finish-all')?.addEventListener('click', () => {
    hideProfileSetup();
    if (typeof pendingAction === 'function') {
      pendingAction();
    }
  });
}
