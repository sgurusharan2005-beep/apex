/**
 * APEX Home View
 * 
 * - Artistic line-art layout with ambient court SVG background
 * - Hero section: "FIND YOUR MATCH" chip + "Pick a sport, find your player."
 * - 3x2 Grid of tilted diagonal cards (Badminton, Tennis, Pickleball, Bowling, Table Tennis, Snooker)
 *   with even spacing on desktop and responsive mobile sizing
 * - Real live open post counters per sport
 * - Infinite animated marquee strip
 * - Recent posts horizontal snap scrolling row with real DB integration
 * - "+ Post a game" triggers
 */

import { getAllSports } from '../sports.js';
import { competeAvailable } from '../services/compete.js';
import { icons } from '../icons.js';
import { esc, partnerPortalUrl, renderAvatar, renderEmptyState, renderErrorState, formatDateLabel, formatSlotLabel } from '../components.js';
import { getCurrentUser, isDemoMode } from '../auth.js';
import { showLoginSheet } from '../auth/login-sheet.js';
import { getOpenPostsCountBySport, getRecentPosts, subscribeToAllPosts } from '../services/posts.js';
import { handleMissingSport } from './add-sport-prompt.js';
import { requestMatch, getRequestsInbox } from '../services/matches.js';
import { showToast, showNotificationToast } from '../services/notifications.js';
import { showPostGameModal } from './post-game.js';
import { renderTurfSection } from './turf-booking.js';
import { checkAndShowMatchCelebration } from './match-celebration.js';

const SPORTS_DATA = [
  {
    id: 'badminton',
    name: 'Badminton',
    svg: '<circle cx="24" cy="39" r="5" class="a"/><path d="M20 35 13 9M28 35l7-26M24 34V9M13 9Q24 3 35 9M16.5 22h15"/>',
    gif: 'assets/sports/badminton.gif',
    cls: '',
    bg: 'var(--bg)'
  },
  {
    id: 'tennis',
    name: 'Tennis',
    svg: '<circle cx="24" cy="24" r="17"/><path class="a" d="M9 14q11 10 0 20M39 14q-11 10 0 20"/>',
    gif: 'assets/sports/tennis.gif',
    cls: 'g',
    bg: 'var(--accent)'
  },
  {
    id: 'pickleball',
    name: 'Pickleball',
    svg: '<circle cx="24" cy="24" r="17"/><g class="a"><circle cx="24" cy="14" r="1.6"/><circle cx="16" cy="20" r="1.6"/><circle cx="32" cy="20" r="1.6"/><circle cx="24" cy="25" r="1.6"/><circle cx="15" cy="30" r="1.6"/><circle cx="33" cy="30" r="1.6"/><circle cx="24" cy="35" r="1.6"/></g>',
    gif: 'assets/sports/pickleball.gif',
    cls: 'k',
    bg: 'var(--text)'
  },
  {
    id: 'bowling',
    name: 'Bowling',
    svg: '<circle cx="16" cy="30" r="11"/><circle class="a" cx="13" cy="27" r="1.5"/><circle class="a" cx="17" cy="25" r="1.5"/><circle class="a" cx="16" cy="31" r="1.5"/><path d="M34 6a4 4 0 0 1 4 4c0 2.4-1.2 4.6-2 7l2 17a4 4 0 0 1-4 4h-2a4 4 0 0 1-4-4l2-17c-.8-2.4-2-4.6-2-7a4 4 0 0 1 4-4z"/><line x1="29" y1="16" x2="37" y2="16"/><line x1="29" y1="20" x2="37" y2="20"/>',
    gif: 'assets/sports/bowling.gif',
    cls: 'g',
    bg: 'var(--accent)'
  },
  {
    id: 'tabletennis',
    name: 'Table Tennis',
    svg: '<circle cx="20" cy="20" r="12"/><path d="M29 29l9 10"/><circle class="a" cx="38" cy="11" r="3.5"/>',
    gif: 'assets/sports/tabletennis.gif',
    cls: 'k',
    bg: 'var(--text)'
  },
  {
    id: 'snooker',
    name: 'Snooker',
    svg: '<circle cx="31" cy="31" r="9"/><circle class="a" cx="31" cy="31" r="3"/><path d="M6 6l13 13"/><circle cx="35" cy="12" r="5"/>',
    gif: 'assets/sports/snooker.gif',
    cls: '',
    bg: 'var(--bg)'
  }
];

export async function renderHomeView(container) {
  container.innerHTML = `
    <!-- Hero Section -->
    <section class="hero">
      <div class="hero-top-row">
        <span class="chip">FIND YOUR MATCH</span>
        <a href="${partnerPortalUrl()}" id="btn-hero-partner" class="btn-pill btn-sm hero-partner-btn" aria-label="Partner portal login">
          <svg class="icon-2px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 9.5 5 4h14l2 5.5"/><path d="M3 9.5a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M5 12.5V20h14v-7.5"/><path d="M10 20v-4h4v4"/>
          </svg>
          <span>Partner login</span>
        </a>
      </div>
      <h1>Pick a sport, find <span>your player.</span></h1>
    </section>

    <!-- 3x2 Sports Grid with Tilted Diagonal Cards (Icons on mobile, GIFs on desktop) -->
    <main class="grid sports-grid" id="grid" role="region" aria-label="Available sports">
      ${SPORTS_DATA.map((sport, i) => `
        <a href="#/sport/${esc(sport.id)}" 
           class="tile sport-tile ${sport.cls}" 
           style="--i: ${i}; --c: ${sport.bg};" 
           data-sport="${esc(sport.id)}" 
           id="tile-${esc(sport.id)}"
           aria-label="${esc(sport.name)}">
          <div class="ic">
            <svg class="sport-svg-icon" viewBox="0 0 48 48">${sport.svg}</svg>
            <img class="sport-gif-icon" src="${esc(sport.gif)}" alt="${esc(sport.name)} player" loading="lazy" />
          </div>
          <b>${esc(sport.name)}</b>
          <span class="tile-count open-count" id="count-${esc(sport.id)}">0 open</span>
        </a>
      `).join('')}
    </main>

    <!-- Infinite Scrolling Marquee Strip -->
    <div class="mq" aria-hidden="true">
      <div id="mq">
        ${['Badminton', 'Tennis', 'Pickleball', 'Bowling', 'Table Tennis', 'Snooker',
           'Badminton', 'Tennis', 'Pickleball', 'Bowling', 'Table Tennis', 'Snooker',
           'Badminton', 'Tennis', 'Pickleball', 'Bowling', 'Table Tennis', 'Snooker']
          .map(s => `<span>${s}<i></i></span>`).join('')}
      </div>
    </div>

    <!-- Shown only when these features are available -->
    <nav class="more-play" id="more-play" aria-label="More ways to play">
      <a class="card" href="#/compete" data-feature="compete" hidden><strong>Compete</strong><span>Weekend tournament and weekly leaderboard</span></a>
    </nav>

    <!-- Recent Posts Section (Horizontal Snap Scrolling) -->
    <section class="recent-posts-section" id="recent-posts-section">
      <div class="section-header" style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px;">
        <div>
          <span class="section-kicker">Discovery</span>
          <h2 class="section-title">Recent <span class="hl">Open Posts</span></h2>
        </div>
        <div style="display: flex; align-items: center; gap: 10px;">
          <span class="text-muted scroll-hint" style="font-size: 0.82rem;">Swipe for more →</span>
          <div class="carousel-nav-arrows" id="recent-posts-arrows">
            <button type="button" id="btn-recent-prev" class="btn-icon-sm" aria-label="Previous open games" disabled>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <button type="button" id="btn-recent-next" class="btn-icon-sm" aria-label="Next open games">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
          </div>
        </div>
      </div>

      <div class="h-scroll-row" id="recent-posts-row" role="region" aria-label="Recent open posts">
        <div class="post-card skeleton-post-card" aria-busy="true" aria-label="Loading open games">
          <div class="skeleton skeleton-title"></div>
          <div class="skeleton skeleton-text"></div>
          <div class="skeleton skeleton-text" style="width: 85%;"></div>
        </div>
        <div class="post-card skeleton-post-card" aria-hidden="true">
          <div class="skeleton skeleton-title"></div>
          <div class="skeleton skeleton-text"></div>
          <div class="skeleton skeleton-text" style="width: 75%;"></div>
        </div>
      </div>
    </section>

    <!-- Turf & Court Booking -->
    <section class="turf-section" id="turf-booking-section" aria-label="Turf and court booking"></section>

    <!-- About APEX Section (compact: fits one screen on phone and desktop) -->
    <section class="about-apex-section" id="about-apex-section" aria-label="About APEX">
      <div class="about-header">
        <span class="chip">WHY APEX</span>
        <h2>Your game shouldn’t wait. <span>Discover. Match. Compete.</span></h2>
        <p class="about-lead">Find a nearby 1v1 partner at your level, on your schedule.</p>
      </div>

      <div class="about-grid">
        <div class="about-card">
          <div class="about-card-badge">01</div>
          <div><h3>Skill-based matching</h3><p>By <b>sport, skill, place and time</b>.</p></div>
        </div>
        <div class="about-card highlight">
          <div class="about-card-badge">02</div>
          <div><h3>Can’t find a partner?</h3><p>Post your game. Your next opponent is one tap away.</p></div>
        </div>
        <div class="about-card">
          <div class="about-card-badge">03</div>
          <div><h3>Elo rating</h3><p>Win to climb and unlock tougher opponents.</p></div>
        </div>
      </div>

      <div class="about-team">
        <span class="team-label">Built by</span>
        <span class="team-names">Muni Chandrasekar Reddy · Bala Roshini · Rajavinothan M.R</span>
      </div>
    </section>
  `;

  // Reveal the links without holding up the rest of the page
  competeAvailable().then((ok) => {
    const link = container.querySelector('[data-feature="compete"]');
    if (link) link.hidden = !ok;
  });


  // Size the 6 sport tiles so they all fit on the first screen
  requestAnimationFrame(() => fitSportGrid(container));
  if (document.fonts?.ready) document.fonts.ready.then(() => fitSportGrid(container));

  // Load real counts asynchronously
  loadSportCounts(container);

  // Load recent posts into horizontal snap row
  loadRecentPostsRow(container);

  // Live: a game posted (or matched / cancelled) on any phone updates this
  // screen without a reload
  startHomeLiveUpdates(container);

  // Turf & court booking section
  renderTurfSection(container.querySelector('#turf-booking-section'));

  // Check for newly confirmed match and pop celebration in the middle of home screen
  setTimeout(() => {
    checkAndShowMatchCelebration();
  }, 220);
}

/**
 * Make all six sport tiles fit on the first screen at any size:
 * tile height = space left between the grid top and the bottom of the
 * viewport (minus the mobile nav). Never grows tiles beyond their natural size.
 * Phones held sideways get a single row of six.
 */
function fitSportGrid(container) {
  const grid = container.querySelector('#grid');
  if (!grid || !grid.isConnected) return;
  const tiles = grid.querySelectorAll('.tile');
  if (!tiles.length) return;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const isDesktop = vw >= 768;
  const landscapePhone = vh <= 500 && vw > vh;

  // Measure natural sizes first
  grid.classList.remove('fit');
  grid.classList.toggle('six-col', landscapePhone);
  grid.style.removeProperty('--tile-h');
  grid.style.removeProperty('--ic-size');

  const mq = container.querySelector('.mq');
  if (mq) mq.style.removeProperty('margin-top');

  const rows = landscapePhone ? 1 : 2;
  const naturalH = tiles[0].offsetHeight;
  const naturalIc = tiles[0].querySelector('.ic')?.offsetWidth || 48;
  const nav = document.querySelector('.bottom-nav');
  const navH = nav && getComputedStyle(nav).display !== 'none' ? nav.offsetHeight : 0;
  const gridTop = grid.getBoundingClientRect().top + window.scrollY;
  const rowGap = parseFloat(getComputedStyle(grid).rowGap) || 12;

  // On desktop, budget space for the slightly tilted runner strip so it sits cleanly with balanced breathing room
  const mqH = (isDesktop && mq) ? (mq.offsetHeight + 30) : 0;
  const breathing = isDesktop ? 30 : 18;

  const available = vh - navH - gridTop - mqH - breathing;
  const fitH = Math.floor((available - rowGap * (rows - 1)) / rows);
  const minH = landscapePhone ? 80 : 92;
  const tileH = landscapePhone ? Math.max(minH, Math.min(fitH, 150)) : Math.max(minH, Math.min(naturalH, fitH));
  const icSize = Math.round(Math.max(30, Math.min(naturalIc, tileH * (landscapePhone ? 0.38 : 0.44))));

  grid.style.setProperty('--tile-h', `${tileH}px`);
  grid.style.setProperty('--ic-size', `${icSize}px`);
  grid.classList.add('fit');
}

let fitResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(fitResizeTimer);
  fitResizeTimer = setTimeout(() => {
    const main = document.getElementById('app-content');
    if (main && main.querySelector('#grid')) fitSportGrid(main);
    const turfMount = main && main.querySelector('#turf-booking-section');
    if (turfMount) renderTurfSection(turfMount); // preview count adapts to width
  }, 120);
});

/**
 * Fetch and populate counts for the 3x2 sport grid
 */
let homeLiveCleanup = null;

/**
 * Keep the sport counts and "Recent Open Posts" row live while Home is shown.
 * - Realtime: new open posts arrive instantly from Supabase.
 * - A post that becomes matched/cancelled is no longer readable by other
 *   players, so the database sends them no event for it; a light refresh
 *   every 30 s (and when the tab becomes visible again) covers that.
 */
function startHomeLiveUpdates(container) {
  if (typeof homeLiveCleanup === 'function') homeLiveCleanup();

  const marker = container.querySelector('#recent-posts-row');
  let timer = null;
  const stillOnHome = () => !!marker && document.body.contains(marker);

  const refresh = () => {
    if (!stillOnHome()) return stop();
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!stillOnHome()) return stop();
      loadSportCounts(container);
      loadRecentPostsRow(container);
    }, 300);
  };

  const unsubscribe = subscribeToAllPosts(refresh);
  const poll = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 30000);
  const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
  document.addEventListener('visibilitychange', onVisible);

  function stop() {
    clearTimeout(timer);
    clearInterval(poll);
    document.removeEventListener('visibilitychange', onVisible);
    try { unsubscribe(); } catch (e) {}
    if (homeLiveCleanup === stop) homeLiveCleanup = null;
  }
  homeLiveCleanup = stop;
}

async function loadSportCounts(container) {
  try {
    const counts = await getOpenPostsCountBySport();
    Object.entries(counts).forEach(([sportId, count]) => {
      const el = container.querySelector(`#count-${sportId}`);
      if (el) {
        el.textContent = `${count} open`;
        el.style.opacity = '1';
      }
    });
  } catch (e) {
    console.warn('[APEX Home] Could not load counts:', e);
  }
}

/**
 * Fetch and render horizontal scrolling post cards
 */
async function loadRecentPostsRow(container) {
  const row = container.querySelector('#recent-posts-row');
  if (!row) return;

  const prevBtn = container.querySelector('#btn-recent-prev');
  const nextBtn = container.querySelector('#btn-recent-next');
  const arrowsWrap = container.querySelector('#recent-posts-arrows');

  function updateArrowState() {
    if (!prevBtn || !nextBtn) return;
    const maxScroll = row.scrollWidth - row.clientWidth;
    if (maxScroll <= 6) {
      if (arrowsWrap) arrowsWrap.style.display = 'none';
      return;
    }
    if (arrowsWrap) arrowsWrap.style.display = 'inline-flex';
    prevBtn.disabled = row.scrollLeft <= 4;
    nextBtn.disabled = row.scrollLeft >= maxScroll - 4;
  }

  if (prevBtn && nextBtn && !prevBtn.dataset.wired) {
    prevBtn.dataset.wired = 'true';
    prevBtn.addEventListener('click', () => {
      row.scrollBy({ left: -row.clientWidth, behavior: 'smooth' });
    });
    nextBtn.addEventListener('click', () => {
      row.scrollBy({ left: row.clientWidth, behavior: 'smooth' });
    });
    row.addEventListener('scroll', updateArrowState, { passive: true });
    window.addEventListener('resize', updateArrowState, { passive: true });
  }

  try {
    const [{ posts }, me] = await Promise.all([getRecentPosts(10), getCurrentUser()]);
    if (!posts || posts.length === 0) {
      row.innerHTML = `
        <div style="min-width: 100%; width: 100%;">
          ${renderEmptyState({
            title: 'No open games right now',
            message: 'Be the first to post a game and find an opponent nearby!',
            actionLabel: 'Post a game',
            actionId: 'empty-post-cta',
            icon: icons.matches
          })}
          ${isDemoMode() ? `
            <div class="demo-seed-cta">
              <span class="text-muted">Demo mode · want to see it in action?</span>
              <div style="display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 6px;">
                <button id="btn-load-sample" class="btn-pill btn-outline btn-sm" type="button">Load sample games</button>
                <button id="btn-demo-celebration" class="btn-pill btn-outline btn-sm" type="button">Preview Match Pop</button>
              </div>
            </div>
          ` : ''}
        </div>
      `;
      row.querySelector('#empty-post-cta')?.addEventListener('click', () => {
        showPostGameModal({ onComplete: () => renderHomeView(container) });
      });
      row.querySelector('#btn-load-sample')?.addEventListener('click', async () => {
        const { loadSampleGames } = await import('../demo-seed.js');
        const added = loadSampleGames();
        showToast(added ? `Loaded ${added} sample games` : 'Sample games already loaded');
        renderHomeView(container);
      });
      row.querySelector('#btn-demo-celebration')?.addEventListener('click', () => {
        if (window.apexTriggerCelebration) window.apexTriggerCelebration();
      });
      requestAnimationFrame(updateArrowState);
      return;
    }
    const pendingIds = new Set();
    if (me) {
      const { sent } = await getRequestsInbox();
      sent.filter((r) => r.status === 'pending').forEach((r) => pendingIds.add(r.post_id));
    }

    row.innerHTML = posts.map((post) => `
      <div class="post-card">
        <div class="post-card-header">
          <div style="display: flex; align-items: center; gap: 8px;">
            ${renderAvatar({ name: post.poster_name, photoUrl: post.poster_photo, size: 36 })}
            <div>
              <strong style="font-size: 0.88rem; display: block;">${esc(post.poster_name)}</strong>
              <span style="font-size: 0.72rem; color: var(--muted); text-transform: capitalize;">
                ${esc(post.sport)} · Rating ${post.poster_rating}
              </span>
            </div>
          </div>
          <span class="skill-badge ${esc(post.skill_level)}">${esc(post.skill_level.toUpperCase())}</span>
        </div>

        <div class="post-card-meta">
          <div class="meta-item">
            <span class="label-upper" style="font-size: 0.65rem;">PLACE</span>
            <span class="value" style="font-size: 0.82rem;">${esc(post.place)}</span>
          </div>
          <div class="meta-item">
            <span class="label-upper" style="font-size: 0.65rem;">WHEN</span>
            <span class="value" style="font-size: 0.82rem;">${esc(formatDateLabel(post.scheduled_date))} · ${esc(formatSlotLabel(post.time_slot).split(' · ')[0])}</span>
          </div>
        </div>

        ${post.note ? `
          <p style="font-size: 0.78rem; color: var(--muted); line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
            "${esc(post.note)}"
          </p>
        ` : ''}

        ${me && me.id === post.user_id ? `
          <a href="#/sport/${esc(post.sport)}" class="btn-pill btn-outline btn-block btn-sm">
            <span>Your post · manage</span>
          </a>
        ` : pendingIds.has(post.id) ? `
          <button class="btn-pill btn-block btn-sm btn-requested" disabled>
            <span>Requested</span>
            ${icons.check}
          </button>
        ` : `
          <button class="btn-pill btn-block btn-sm btn-request-recent" data-sport="${esc(post.sport)}" data-post-id="${esc(post.id)}">
            <span>Request to play</span>
            ${icons.chevronRight}
          </button>
        `}
      </div>
    `).join('');

    // Attach request handlers
    row.querySelectorAll('.btn-request-recent').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const user = await getCurrentUser();
        const postId = btn.getAttribute('data-post-id');
        const sport = btn.getAttribute('data-sport');

        if (!user) {
          showLoginSheet({
            pendingActionDesc: 'request to play',
            onComplete: async () => {
              try {
                await requestMatch(postId, sport);
                showToast('Match request sent!');
              } catch (err) {
                if (!handleMissingSport(err)) showToast(err.message || 'Request failed', 'error');
              }
              loadRecentPostsRow(container);
            }
          });
          return;
        }

        try {
          btn.disabled = true;
          await requestMatch(postId, sport);
          showToast('Match request sent!');
          btn.classList.add('btn-requested');
          btn.innerHTML = `<span>Requested</span> ${icons.check}`;
        } catch (err) {
          btn.disabled = false;
          if (!handleMissingSport(err)) showToast(err.message || 'Request failed', 'error');
        }
      });
    });

    // Update carousel arrows availability
    requestAnimationFrame(updateArrowState);
  } catch (err) {
    console.warn('[APEX Home] Could not load recent posts:', err);
    row.innerHTML = `
      <div style="min-width: 100%; width: 100%;">
        ${renderErrorState({
          message: 'Could not load open games. Please check your connection.',
          onRetryId: 'btn-retry-recent'
        })}
      </div>
    `;
    row.querySelector('#btn-retry-recent')?.addEventListener('click', () => loadRecentPostsRow(container));
  }
}
