/** #/compete: weekly leaderboard and weekend tournament, per sport. */
import { icons } from '../icons.js';
import { esc, renderSkeletonList, renderErrorState } from '../components.js';
import { getAllSports } from '../sports.js';
import { getCurrentUser } from '../auth.js';
import { showLoginSheet } from '../auth/login-sheet.js';
import { showToast } from '../services/notifications.js';
import { competeAvailable, getWeeklyBoard, getTournament, setTournamentEntry } from '../services/compete.js';

let sport = 'badminton';

const day = (d) => d.toLocaleDateString([], { day: 'numeric', month: 'short' });

function table(rows, me, empty) {
  if (!rows.length) return `<p class="text-muted" style="font-size: 0.85rem;">${empty}</p>`;
  return `
    <table class="rank-table">
      <thead><tr><th scope="col">#</th><th scope="col">Player</th><th scope="col">Won</th><th scope="col">Played</th><th scope="col">Points</th></tr></thead>
      <tbody>${rows.map((r, i) => `
        <tr class="${r.userId === me ? 'me' : ''}"><td>${i + 1}</td><td>${esc(r.name)}${r.userId === me ? ' (you)' : ''}</td><td>${r.wins}</td><td>${r.played}</td><td><strong>${r.points}</strong></td></tr>`).join('')}
      </tbody>
    </table>`;
}

export async function renderCompeteView(container) {
  const user = await getCurrentUser();
  const header = `
    <div class="section-header" style="margin-top: var(--space-md);">
      <div><span class="label-upper">Compete</span><h2 style="font-size: 1.35rem;">Leaderboards &amp; Tournaments</h2></div>
    </div>`;

  if (!user) {
    container.innerHTML = `<section>${header}<div class="card" style="text-align: center;"><p>Sign in to see this week's players.</p><button class="btn-pill btn-sm" id="btn-compete-login">Sign in</button></div></section>`;
    container.querySelector('#btn-compete-login').addEventListener('click', () => showLoginSheet({ pendingActionDesc: 'see the leaderboard', onComplete: () => renderCompeteView(container) }));
    return;
  }
  if (!(await competeAvailable())) {
    window.location.hash = '#/';
    return;
  }

  container.innerHTML = `<section>${header}${renderSkeletonList(2, 'card')}</section>`;
  let board;
  let tournament;
  try {
    [board, tournament] = await Promise.all([getWeeklyBoard(sport), getTournament(sport)]);
  } catch (err) {
    container.innerHTML = renderErrorState({ message: 'Could not load the leaderboard.', onRetryId: 'btn-compete-retry' });
    container.querySelector('#btn-compete-retry')?.addEventListener('click', () => renderCompeteView(container));
    return;
  }

  const lastDay = new Date(tournament.to.getTime() - 1);
  container.innerHTML = `
    <section>
      ${header}
      <div class="filter-chips-row" role="tablist" aria-label="Choose sport">
        ${getAllSports().map((s) => `<button type="button" class="filter-chip ${s.id === sport ? 'active' : ''}" data-compete-sport="${s.id}">${esc(s.name)}</button>`).join('')}
      </div>

      <div class="card" style="margin-top: 12px;">
        <span class="label-upper">Weekend tournament · ${day(tournament.from)} – ${day(lastDay)}</span>
        <p class="text-muted" style="font-size: 0.82rem; margin: 6px 0 10px;">Join, then play other entrants on Saturday or Sunday. Win 3 points, loss 1. Only confirmed 1v1 results count, once per opponent per day.</p>
        ${table(tournament.rows, user.id, 'No one has joined yet. Be the first.')}
        <button type="button" class="btn-pill btn-sm ${tournament.joined ? 'btn-outline' : ''}" id="btn-tournament" style="margin-top: 10px;">
          ${tournament.joined ? 'Leave tournament' : `Join tournament ${icons.chevronRight}`}
        </button>
      </div>

      <div class="card" style="margin-top: 12px;">
        <span class="label-upper">This week's leaderboard · resets Monday</span>
        ${table(board, user.id, 'No confirmed matches this week yet.')}
      </div>
    </section>`;

  container.querySelectorAll('[data-compete-sport]').forEach((chip) => {
    chip.addEventListener('click', () => {
      sport = chip.getAttribute('data-compete-sport');
      renderCompeteView(container);
    });
  });
  container.querySelector('#btn-tournament').addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try {
      await setTournamentEntry(sport, !tournament.joined);
    } catch (err) {
      showToast(err.message, 'error');
    }
    renderCompeteView(container);
  });
}
