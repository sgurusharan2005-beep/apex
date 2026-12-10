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
import { esc, renderAvatar, renderSkeletonList, renderEmptyState, renderErrorState, formatDateLabel, formatSlotLabel } from '../components.js';
import { getCurrentUser } from '../auth.js';
import { showLoginSheet } from '../auth/login-sheet.js';
import { getPostsBySport, cancelPost, subscribeToSportPosts, getPostById } from '../services/posts.js';
import { handleMissingSport } from './add-sport-prompt.js';
import { requestMatch } from '../services/matches.js';
import { showNotificationToast, showToast } from '../services/notifications.js';
import { getRequestsInbox } from '../services/matches.js';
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

  let currentUser = await getCurrentUser();
  // Posts I already requested (pending) -> show "Requested" state
  let myPendingPostIds = new Set();
  async function refreshMyRequests() {
    currentUser = await getCurrentUser();
    if (!currentUser) {
      myPendingPostIds = new Set();
      return;
    }
    const { sent } = await getRequestsInbox();
    myPendingPostIds = new Set(sent.filter((r) => r.status === 'pending').map((r) => r.post_id));
  }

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
  // silent: live updates keep the current cards on screen while new data loads
  // (no skeleton flash), and wait if the player is mid-tap on a card button
  async function loadPosts({ silent = false } = {}) {
    if (silent && feedEl.querySelector('button:disabled')) {
      setTimeout(() => loadPosts({ silent: true }), 600);
      return;
    }
    const thisRequestId = ++currentRequestId;
    if (!silent || !feedEl.querySelector('.card')) feedEl.innerHTML = renderSkeletonList(3, 'card');

    try {
      await refreshMyRequests();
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
            <span>${esc(formatDateLabel(post.scheduled_date))} · ${esc(formatSlotLabel(post.time_slot))}</span>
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
          ` : myPendingPostIds.has(post.id) ? `
            <button class="btn-pill btn-block btn-sm btn-requested" disabled>
              <span>Requested · waiting for reply</span>
              ${icons.check}
            </button>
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

        // requestMatch also looks the post up in Supabase when it isn't in
        // this phone's cache (posts made on another player's phone)
        const send = async () => {
          const post = getPostById(postId);
          await requestMatch(postId, sportKey, post?.user_id || null);
        };

        if (!user) {
          showLoginSheet({
            pendingActionDesc: 'request to play this match',
            onComplete: async () => {
              const me = await getCurrentUser();
              const post = getPostById(postId);
              // post may be missing from the cache; requestMatch fetches it
              // and itself refuses requests to your own post
              if (me && (!post || post.user_id !== me.id)) {
                try {
                  await send();
                  showNotificationToast({ title: 'Match request sent! 🏸', body: 'The poster has been notified.', actionHash: '#/matches?tab=requests' });
                } catch (err) {
                  if (!handleMissingSport(err)) showToast(err.message || 'Could not send request.', 'error');
                }
              }
              loadPosts();
            }
          });
          return;
        }

        btn.disabled = true;
        btn.innerHTML = `<span>Sending request...</span>`;

        try {
          await send();
          btn.classList.add('btn-requested');
          btn.innerHTML = `<span>Requested · waiting for reply</span> ${icons.check}`;

          showNotificationToast({
            title: 'Match request sent! 🏸',
            body: 'The poster has been notified. Track it in Matches → Requests.',
            actionHash: '#/matches?tab=requests'
          });
        } catch (err) {
          btn.disabled = false;
          btn.innerHTML = `<span>Request to play</span> ${icons.chevronRight}`;
          if (!handleMissingSport(err)) showToast(err.message || 'Error sending request.', 'error');
        }
      });
    });

    feed.querySelectorAll('.btn-cancel-post').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const postId = btn.getAttribute('data-post-id');
        if (confirm('Are you sure you want to cancel this post?')) {
          try {
            await cancelPost(postId);
            showToast('Post cancelled');
          } catch (err) {
            showToast(err.message || 'Could not cancel post.', 'error');
          }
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

  // Live updates: new posts arrive via realtime; posts that become matched or
  // cancelled send no event to other players (they can no longer read them),
  // so also refresh every 30 s and when the tab becomes visible again.
  let liveTimer = null;
  const stillHere = () => document.body.contains(feedEl);
  const liveRefresh = () => {
    if (!stillHere()) return stopLive();
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => { if (stillHere()) loadPosts({ silent: true }); }, 300);
  };
  const unsubscribeLive = subscribeToSportPosts(sport.id, liveRefresh);
  const livePoll = setInterval(() => { if (document.visibilityState === 'visible') liveRefresh(); }, 30000);
  const onVisible = () => { if (document.visibilityState === 'visible') liveRefresh(); };
  document.addEventListener('visibilitychange', onVisible);
  function stopLive() {
    clearTimeout(liveTimer);
    clearInterval(livePoll);
    document.removeEventListener('visibilitychange', onVisible);
    try { unsubscribeLive(); } catch (e) {}
    if (activeRealtimeCleanup === stopLive) activeRealtimeCleanup = null;
  }
  activeRealtimeCleanup = stopLive;

  // Initial load
  loadPosts();
}
