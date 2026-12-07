/**
 * APEX Match Celebration Popup
 * 
 * Pops in the middle of the screen when a match is made:
 * - Backdrop blur blurring out the background
 * - Headline: "YAYY YOU A PLAY PARTNER NOW"
 * - Partner ID Card with Profile & Message options in a horizontal manner
 * - Line-art athletic styling, theme-consistent colors (no confetti)
 *
 * Shown to BOTH players the moment a match is made, on whatever page they are
 * on. The notification for it stays in the bell list only (no pop-up).
 * It stays open until the player closes it or taps Message.
 */

import { icons } from '../icons.js';
import { esc, renderAvatar, formatDateLabel, formatSlotLabel } from '../components.js';
import { getCurrentUser, getLocalProfileById } from '../auth.js';
import { getMatches } from '../services/matches.js';
import { getAllSports } from '../sports.js';

let activeCelebrationMatchId = null;

/**
 * Checks for any active match involving the current user that has not
 * yet been celebrated, and displays the celebration popup in the center.
 */
export async function checkAndShowMatchCelebration(forceMatch = null) {
  const user = await getCurrentUser();

  if (forceMatch) {
    showMatchCelebrationModal(forceMatch, user || { id: 'demo-user', full_name: 'You' });
    return;
  }

  if (!user) return;

  try {
    const activeMatches = await getMatches({ status: 'active' });
    if (!activeMatches || activeMatches.length === 0) return;

    const celebratedKey = `apex_celebrated_matches_${user.id}`;
    let celebratedIds = [];
    try {
      celebratedIds = JSON.parse(localStorage.getItem(celebratedKey) || '[]');
    } catch (e) {
      celebratedIds = [];
    }

    const celebratedSet = new Set(celebratedIds);
    // Newest uncelebrated match made in the last 24 hours (a first login on a
    // new device should not celebrate old matches)
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    const uncelebrated = activeMatches.find(
      (m) => !celebratedSet.has(m.id) && (!m.created_at || Date.parse(m.created_at) > dayAgo)
    );
    if (!uncelebrated) return;
    if (activeCelebrationMatchId === uncelebrated.id) return;

    // Mark as celebrated so it doesn't repeatedly show
    celebratedSet.add(uncelebrated.id);
    try {
      localStorage.setItem(celebratedKey, JSON.stringify([...celebratedSet]));
    } catch (e) {}

    showMatchCelebrationModal(uncelebrated, user);
  } catch (err) {
    console.warn('[APEX Celebration] Error checking celebration matches:', err);
  }
}

function markCelebrated(userId, matchId) {
  const key = `apex_celebrated_matches_${userId}`;
  try {
    const ids = new Set(JSON.parse(localStorage.getItem(key) || '[]'));
    if (ids.has(matchId)) return false;
    ids.add(matchId);
    localStorage.setItem(key, JSON.stringify([...ids]));
  } catch (e) {}
  return true;
}

/**
 * Show the celebration for one specific match, right now, on any page.
 * Used when the player accepts a request, and when the other player's
 * "request accepted" notification arrives. Shown once per match per device.
 */
export async function celebrateMatch(matchId) {
  if (!matchId || activeCelebrationMatchId === matchId) return;
  const user = await getCurrentUser();
  if (!user) return;
  let match = null;
  for (let attempt = 0; attempt < 3 && !match; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 700));
    try {
      match = (await getMatches({ status: 'all' })).find((m) => m.id === matchId) || null;
    } catch (e) {}
  }
  if (!match || match.status !== 'active') return;
  if (activeCelebrationMatchId === matchId) return;
  if (!markCelebrated(user.id, matchId)) return;
  showMatchCelebrationModal(match, user);
}

/**
 * Displays the celebration modal for a specific match
 */
export function showMatchCelebrationModal(match, currentUser) {
  if (!match) return;

  activeCelebrationMatchId = match.id;

  const currentUserId = currentUser?.id;
  const isP1 = match.player1_id === currentUserId;
  const opponentId = match.opponent_id || (isP1 ? match.player2_id : match.player1_id);
  const opponentProfile = getLocalProfileById(opponentId) || {};
  const opponentName = match.opponent_name || opponentProfile.full_name || 'Your Partner';
  const opponentPhoto = match.opponent_photo || opponentProfile.photo_url || null;
  const sport = match.sport || 'badminton';
  const rating = match.opponent_rating || opponentProfile.sports_ratings?.[sport] || 1000;
  const venue = match.venue || 'Agreed Court';
  const dateStr = formatDateLabel(match.scheduled_date);
  const slotStr = formatSlotLabel(match.time_slot);
  const shortId = (opponentId || '1001').replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase();
  const skillLevel = rating < 1100 ? 'Beginner' : rating < 1400 ? 'Intermediate' : 'Advanced';

  let container = document.getElementById('match-celebration-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'match-celebration-container';
    document.body.appendChild(container);
  }

  container.innerHTML = `
    <!-- Blurred Background Overlay -->
    <div class="match-celebration-backdrop visible" id="celebration-backdrop"></div>

    <!-- Centered Celebration Dialog -->
    <div class="match-celebration-dialog visible" role="dialog" aria-modal="true" aria-labelledby="celebration-title">
      <!-- Close Button -->
      <button class="celebration-close-btn" id="btn-close-celebration" type="button" aria-label="Close celebration">
        ${icons.close}
      </button>

      <!-- Badge / Header -->
      <div class="celebration-badge-wrap">
        <span class="celebration-badge">
          <span class="celebration-pulse-dot"></span>
          1v1 MATCH CONFIRMED
        </span>
      </div>

      <!-- Main Celebration Headline -->
      <h2 class="celebration-title" id="celebration-title">YAYY YOU A PLAY PARTNER NOW</h2>
      <p class="celebration-subtitle">
        You and <strong>${esc(opponentName)}</strong> are officially matched for 
        <span class="celebration-sport-name">${esc(sport.toUpperCase())}</span>!
      </p>

      <!-- Main Opponent ID Card (Line-Art Athletic Pass) -->
      <div class="player-id-card" id="player-id-card">
        <!-- Top Row: Sport + ID Tag -->
        <div class="id-card-top">
          <span class="id-card-sport">
            ${icons[sport] || icons.matches}
            <strong>${esc(sport.toUpperCase())}</strong>
          </span>
          <span class="id-card-tag">ID #APX-${esc(shortId)}</span>
        </div>

        <!-- Middle Row: Avatar & Profile Details -->
        <div class="id-card-body">
          <div class="id-avatar-wrap">
            ${renderAvatar({ name: opponentName, photoUrl: opponentPhoto, size: 62 })}
            <span class="id-online-badge" title="Active Player"></span>
          </div>
          <div class="id-player-info">
            <h3 class="id-player-name">${esc(opponentName)}</h3>
            <div class="id-badge-strip">
              <span class="id-rating-chip">★ ${rating} ELO</span>
              <span class="id-skill-chip">${skillLevel}</span>
            </div>
            ${opponentProfile.age ? `<div class="id-age-text">Age ${esc(opponentProfile.age)} · Verified Member</div>` : `<div class="id-age-text">Verified APEX Player</div>`}
          </div>
        </div>

        <!-- Venue & Time Row -->
        <div class="id-meta-row">
          <div class="id-meta-col">
            <span class="id-meta-label">COURT / VENUE</span>
            <div class="id-meta-val">${icons.pin} <span>${esc(venue)}</span></div>
          </div>
          <div class="id-meta-col">
            <span class="id-meta-label">SCHEDULE</span>
            <div class="id-meta-val">${icons.clock} <span>${esc(dateStr)} · ${esc(slotStr)}</span></div>
          </div>
        </div>

        <!-- Horizontal Action Buttons (Profile & Message Options) -->
        <div class="id-card-actions" role="group" aria-label="Match actions">
          <button id="btn-celebration-profile" class="btn-pill btn-outline btn-sm id-btn-profile" type="button">
            ${icons.profile}
            <span>View Profile</span>
          </button>
          <button id="btn-celebration-message" class="btn-pill btn-sm id-btn-message" type="button">
            ${icons.chat}
            <span>Message</span>
          </button>
        </div>
      </div>

      <!-- Expandable Detailed Profile Sheet (Smoothly shown when "View Profile" is clicked) -->
      <div class="opponent-profile-drawer" id="opponent-profile-drawer" style="display: none;">
        <div class="drawer-header">
          <h4 style="font-size: 0.95rem; font-weight: 700; margin: 0;">Opponent Full Profile</h4>
          <button id="btn-back-to-card" class="btn-pill btn-outline btn-sm" style="padding: 4px 10px; font-size: 0.75rem;" type="button">
            ← Back
          </button>
        </div>

        <div class="drawer-content">
          <div class="drawer-ratings-title">SPORTS RATINGS & SKILL</div>
          <div class="drawer-sports-grid">
            ${getAllSports().map((s) => {
              const sRating = opponentProfile.sports_ratings?.[s.id] || s.defaultRating;
              const hasExp = opponentProfile.sports_experience?.includes(s.id);
              return `
                <div class="drawer-sport-item ${s.id === sport ? 'current-sport' : ''}">
                  <span class="drawer-sport-name">${icons[s.id] || icons.matches} ${esc(s.name)}</span>
                  <span class="drawer-sport-rating"><b>${sRating}</b> Elo ${hasExp ? '· Active' : ''}</span>
                </div>
              `;
            }).join('')}
          </div>

          <div class="drawer-safety-box">
            <svg class="icon-2px" viewBox="0 0 24 24" style="width: 16px; height: 16px; color: var(--accent-pressed); flex-shrink: 0;">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
            </svg>
            <span>Verified Phone Onboarding · Safe 1v1 Community Player</span>
          </div>

          <button id="btn-drawer-chat" class="btn-pill btn-block btn-sm" style="margin-top: 14px; background-color: var(--accent); color: #111;" type="button">
            ${icons.chat}
            <span>Start Chat & Agree Court</span>
          </button>
        </div>
      </div>

      <!-- Bottom Dismiss Link -->
      <button class="celebration-dismiss-link" id="btn-dismiss-celebration" type="button">
        Close
      </button>
    </div>
  `;

  // Close / Dismiss helper
  function dismissModal() {
    const backdrop = container.querySelector('#celebration-backdrop');
    const dialog = container.querySelector('.match-celebration-dialog');
    if (backdrop) backdrop.classList.remove('visible');
    if (dialog) dialog.classList.remove('visible');
    setTimeout(() => {
      container.innerHTML = '';
      activeCelebrationMatchId = null;
    }, 280);
  }

  // Click listeners
  container.querySelector('#btn-close-celebration')?.addEventListener('click', dismissModal);
  container.querySelector('#btn-dismiss-celebration')?.addEventListener('click', dismissModal);

  // Message option: navigate directly to 1v1 chat with match partner
  container.querySelector('#btn-celebration-message')?.addEventListener('click', () => {
    dismissModal();
    window.location.hash = `#/chat/${match.id}`;
  });

  // Drawer Chat button
  container.querySelector('#btn-drawer-chat')?.addEventListener('click', () => {
    dismissModal();
    window.location.hash = `#/chat/${match.id}`;
  });

  // View Profile option: flip to detailed opponent profile view
  const $idCard = container.querySelector('#player-id-card');
  const $drawer = container.querySelector('#opponent-profile-drawer');
  const $profileBtn = container.querySelector('#btn-celebration-profile');
  const $backBtn = container.querySelector('#btn-back-to-card');

  $profileBtn?.addEventListener('click', () => {
    if ($idCard && $drawer) {
      $idCard.style.display = 'none';
      $drawer.style.display = 'block';
    }
  });

  $backBtn?.addEventListener('click', () => {
    if ($idCard && $drawer) {
      $drawer.style.display = 'none';
      $idCard.style.display = 'block';
    }
  });

  // ESC key dismiss listener
  const onEsc = (e) => {
    if (e.key === 'Escape') {
      dismissModal();
      window.removeEventListener('keydown', onEsc);
    }
  };
  window.addEventListener('keydown', onEsc);
}

// Global debug/test helper for easily previewing celebration
if (typeof window !== 'undefined') {
  window.apexTriggerCelebration = function(customMatch) {
    const mockMatch = customMatch || {
      id: `mock-match-${Date.now()}`,
      sport: 'badminton',
      opponent_name: 'Alex Chen',
      opponent_id: 'usr_alex_chen',
      opponent_rating: 1240,
      venue: 'Elite Sports Arena',
      scheduled_date: new Date().toISOString().split('T')[0],
      time_slot: '06:00 PM - 07:00 PM',
      status: 'active'
    };
    checkAndShowMatchCelebration(mockMatch);
  };
}
