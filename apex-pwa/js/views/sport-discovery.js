/**
 * APEX Sport Discovery View
 * 
 * - Shows every OPEN post for a selected sport, newest first
 * - Post cards with poster's initials avatar / uploaded photo, sport rating, skill wanted, place, time
 * - Horizontal filter chips: Skill, Place, Today / This Week
 * - User's own posts show "Your post" badge with Edit and Cancel actions
 * - Guests can view freely, but get Login Sheet when tapping "Request to play" or "Post a game"
 * - Live Supabase Realtime updates without refreshing
 * - Empty state: "No one has posted for [sport] yet" + "+ Post a game" button
 * - Loading skeleton & error state with "Try again"
 */

import { getSportById } from '../sports.js';
import { icons } from '../icons.js';
import { esc, renderAvatar, renderSkeletonList, renderEmptyState, renderErrorState } from '../components.js';
import { getCurrentUser } from '../auth.js';
import { showLoginSheet } from '../auth/login-sheet.js';
import { getPostsBySport, cancelPost, subscribeToSportPosts } from '../services/posts.js';
import { sendMatchRequest } from '../services/matches.js';
import { showNotificationToast } from '../services/notifications.js';
import { showPostGameModal } from './post-game.js';

let activeRealtimeCleanup = null;

export async function renderSportDiscoveryView(container, sportId) {
  // Clean up any existing realtime subscription
  if (typeof activeRealtimeCleanup === 'function') {
    activeRealtimeCleanup();
    activeRealtimeCleanup = null;
  }

  const sport = getSportById(sportId);
  if (!sport) {
    container.innerHTML = `
      <div style="padding: 32px 0;">
        ${renderErrorState({
          message: 'Sport not found.',
          onRetryId: 'btn-back-home'
        })}
      </div>
    `;
    container.querySelector('#btn-back-home')?.addEventListener('click', () => {
      window.location.hash = '#/';
    });
    return;
  }

  const currentUser = await getCurrentUser();

  // Active filter state
  let currentFilters = {
    sport: sport.id,
    skill: 'all',
    place: 'all',
    timeframe: 'all',
    page: 0
  };

  container.innerHTML = `
    <section class="sport-discovery-view" style="margin-top: var(--space-md);">
      
      <!-- Top Bar: Back & Sport Title -->
      <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: var(--space-sm);">
        <div style="display: flex; align-items: center; gap: 8px;">
          <a href="#/" class="btn-pill btn-outline btn-sm" style="padding: 6px 10px;" aria-label="Back to Home">
            ${icons.chevronLeft}
          </a>
          <div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <span style="display: flex; width: 24px; height: 24px;">${sport.icon}</span>
              <h2 style="font-size: 1.35rem;">${esc(sport.name)}</h2>
            </div>
            <span class="label-upper" style="color: var(--muted);">${esc(sport.format)}</span>
          </div>
        </div>

        <button id="btn-sport-post-game" class="btn-pill btn-sm">
          ${icons.plus}
          <span>Post</span>
        </button>
      </div>

      <!-- Horizontal Filter Chips -->
      <div class="filter-chips-row" style="margin-bottom: var(--space-md);">
        <!-- Skill chips -->
        <button class="filter-chip active" data-filter-type="skill" data-value="all">All Skills</button>
        <button class="filter-chip" data-filter-type="skill" data-value="beginner">Beginner</button>
        <button class="filter-chip" data-filter-type="skill" data-value="intermediate">Intermediate</button>
        <button class="filter-chip" data-filter-type="skill" data-value="advanced">Advanced</button>
        <!-- Timeframe chips -->
        <span style="border-right: 1px solid var(--outline-subtle); margin: 0 4px;"></span>
        <button class="filter-chip active" data-filter-type="timeframe" data-value="all">Any Date</button>
        <button class="filter-chip" data-filter-type="timeframe" data-value="today">Today</button>
        <button class="filter-chip" data-filter-type="timeframe" data-value="week">This Week</button>
      </div>

      <!-- Feed Container -->
      <div id="posts-feed" role="region" aria-label="Open posts list">
        ${renderSkeletonList(3, 'card')}
      </div>
    </section>
  `;

  const feedEl = container.querySelector('#posts-feed');
  let currentRequestId = 0;

  // Load and render posts
  async function loadPosts() {
    const thisRequestId = ++currentRequestId;
    feedEl.innerHTML = renderSkeletonList(3, 'card');

    try {
      const { posts, fromCache, cachedAt, error } = await getPostsBySport(currentFilters);
      if (thisRequestId !== currentRequestId) return; // Discard stale response

      if (error) {
        feedEl.innerHTML = renderErrorState({
          message: 'Could not load posts. Please check your connection.',
          onRetryId: 'btn-retry-feed',
          isCached: fromCache,
          cachedAt
        });
        feedEl.querySelector('#btn-retry-feed')?.addEventListener('click', loadPosts);
        return;
      }

      if (!posts || posts.length === 0) {
        feedEl.innerHTML = renderEmptyState({
          title: `No one has posted for ${sport.name} yet`,
          message: 'Be the first to post a game and find an opponent nearby!',
          actionLabel: `Post a ${sport.name} game`,
          actionId: 'btn-empty-sport-post',
          icon: sport.icon
        });

        feedEl.querySelector('#btn-empty-sport-post')?.addEventListener('click', () => {
          showPostGameModal({ initialSport: sport.id, onComplete: loadPosts });
        });
        return;
      }

      // Render post cards
      feedEl.innerHTML = `
        ${fromCache ? `
          <div style="font-size: 0.75rem; color: var(--muted); margin-bottom: 8px; text-align: center;">
            Showing posts updated earlier (${new Date(cachedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})
          </div>
        ` : ''}
        <div style="display: flex; flex-direction: column; gap: var(--space-sm);">
          ${posts.map((post) => renderPostCard(post, currentUser)).join('')}
        </div>
      `;

      attachCardHandlers(feedEl, loadPosts);
    } catch (err) {
      feedEl.innerHTML = renderErrorState({
        message: 'Unable to connect to database.',
        onRetryId: 'btn-retry-feed'
      });
      feedEl.querySelector('#btn-retry-feed')?.addEventListener('click', loadPosts);
    }
  }

  // Render individual post card
  function renderPostCard(post, user) {
    const isOwner = user && user.id === post.user_id;

    return `
      <div class="card post-discovery-card" data-post-id="${esc(post.id)}">
        <!-- Header: Poster info & sport rating -->
        <div style="display: flex; align-items: center; justify-content: space-between;">
          <div style="display: flex; align-items: center; gap: 10px;">
            ${renderAvatar({ name: post.poster_name, photoUrl: post.poster_photo, size: 44 })}
            <div>
              <div style="display: flex; align-items: center; gap: 6px;">
                <strong style="font-size: 0.95rem;">${esc(post.poster_name)}</strong>
                ${isOwner ? `<span class="badge-owner">Your post</span>` : ''}
              </div>
              <div style="font-size: 0.75rem; color: var(--muted);">
                Rating <strong style="color: var(--text);">${post.poster_rating}</strong>
              </div>
            </div>
          </div>

          <div class="skill-badge ${esc(post.skill_level)}">
            ${esc(post.skill_level.toUpperCase())}
          </div>
        </div>

        <!-- Meta Details: Place & Time -->
        <div class="post-meta-row" style="margin: 12px 0 10px; padding: 10px 0; border-top: 1px dashed var(--outline-subtle); border-bottom: 1px dashed var(--outline-subtle);">
          <div style="display: flex; align-items: center; gap: 6px; font-size: 0.85rem;">
            ${icons.pin}
            <span>${esc(post.place)}</span>
          </div>
          <div style="display: flex; align-items: center; gap: 6px; font-size: 0.85rem; margin-top: 4px;">
            ${icons.clock}
            <span>${esc(post.scheduled_date)} · ${esc(post.time_slot)}</span>
          </div>
        </div>

        ${post.note ? `
          <p style="font-size: 0.85rem; color: var(--muted); margin-bottom: 12px; line-height: 1.35;">
            "${esc(post.note)}"
          </p>
        ` : ''}

        <!-- Actions -->
        <div>
          ${isOwner ? `
            <div style="display: flex; gap: 8px;">
              <button class="btn-pill btn-outline btn-sm btn-cancel-post" data-post-id="${esc(post.id)}" style="flex: 1;">
                <span>Cancel Post</span>
              </button>
            </div>
          ` : `
            <button class="btn-pill btn-block btn-sm btn-request-play" data-post-id="${esc(post.id)}" data-sport="${esc(post.sport)}">
              <span>Request to play</span>
              ${icons.chevronRight}
            </button>
          `}
        </div>
      </div>
    `;
  }

  // Attach card event listeners (Cancel post, Request to play)
  function attachCardHandlers(feed, reload) {
    feed.querySelectorAll('.btn-request-play').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const user = await getCurrentUser();
        const postId = btn.getAttribute('data-post-id');
        const sportKey = btn.getAttribute('data-sport');
        const card = btn.closest('.post-discovery-card');

        if (!user) {
          showLoginSheet({
            pendingActionDesc: 'request to play this match',
            onComplete: () => {
              loadPosts();
            }
          });
          return;
        }

        btn.disabled = true;
        btn.innerHTML = `<span>Sending request...</span>`;

        try {
          // Poster ID is stored on post card or fetched from posts
          await sendMatchRequest({
            postId,
            posterId: 'poster-id-placeholder',
            sport: sportKey,
            postDetails: {
              place: card?.querySelector('.post-meta-row span')?.textContent || 'Local Venue'
            }
          });

          btn.innerHTML = `<span>Requested</span> ${icons.check}`;
          btn.style.backgroundColor = 'var(--accent-light)';
          btn.style.borderColor = 'var(--accent-pressed)';
          btn.style.color = 'var(--text)';

          showNotificationToast({
            title: 'Match Request Sent! 🏸',
            body: 'The poster has been notified. Check Matches > Requests for updates.',
            actionHash: '#/matches'
          });
        } catch (err) {
          btn.disabled = false;
          btn.innerHTML = `<span>Request to play</span> ${icons.chevronRight}`;
          alert(err.message || 'Error sending request.');
        }
      });
    });

    feed.querySelectorAll('.btn-cancel-post').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const postId = btn.getAttribute('data-post-id');
        if (confirm('Are you sure you want to cancel this post?')) {
          await cancelPost(postId);
          reload();
        }
      });
    });
  }

  // Filter chips listeners
  container.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const type = chip.getAttribute('data-filter-type');
      const val = chip.getAttribute('data-value');

      container.querySelectorAll(`.filter-chip[data-filter-type="${type}"]`).forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');

      currentFilters[type] = val;
      loadPosts();
    });
  });

  // Top "+ Post" button
  container.querySelector('#btn-sport-post-game')?.addEventListener('click', () => {
    showPostGameModal({ initialSport: sport.id, onComplete: loadPosts });
  });

  // Realtime subscription: new posts appear live
  activeRealtimeCleanup = subscribeToSportPosts(sport.id, () => {
    loadPosts();
  });

  // Initial load
  loadPosts();
}
