/**
 * "How did your match go?" prompt (like rating a ride when you reopen a cab
 * app). If a match slot ended 24+ hours ago and the result is still missing,
 * ask when the player comes back.
 */

import { icons } from '../icons.js';
import { esc, formatDateLabel } from '../components.js';
import { getSportById } from '../sports.js';
import { getCurrentUser } from '../auth.js';
import { getMatches, reportMatchResult, confirmMatchResult, disputeMatchResult } from '../services/matches.js';
import { showToast } from '../services/notifications.js';

const ID = 'result-prompt';
const ASK_AFTER_MS = 24 * 3600000;
const SNOOZE_MS = 12 * 3600000;
const snoozeKey = (matchId) => `apex_result_snooze_${matchId}`;

/** End of the match slot in IST, e.g. "Evening (5:00 – 8:00 PM)" -> 20:00 */
export function slotEndTime(date, slot) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(date))) return null;
  const m = String(slot || '').match(/–\s*(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  const hour = m ? (Number(m[1]) % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0) : 23;
  return new Date(`${String(date).slice(0, 10)}T${String(hour).padStart(2, '0')}:${m ? m[2] : '59'}:00+05:30`).getTime();
}

function needsAnswer(match, userId) {
  const end = slotEndTime(match.scheduled_date, match.time_slot);
  if (!end || Date.now() - end < ASK_AFTER_MS) return false;
  if (Number(localStorage.getItem(snoozeKey(match.id)) || 0) > Date.now()) return false;
  if (window.location.hash.includes(match.id)) return false; // already on that match
  if (match.result_status === 'none') return true;
  return match.result_status === 'pending_confirmation' && match.reported_by_id !== userId;
}

let checking = false;

export async function maybeAskForResult() {
  if (checking || document.getElementById(ID)) return;
  checking = true;
  try {
    const user = await getCurrentUser();
    if (!user) return;
    const match = (await getMatches({ status: 'active' })).find((m) => needsAnswer(m, user.id));
    // Never stack on top of another dialog (login, profile setup, match screen)
    if (!match || document.querySelector('.modal-dialog.visible, .bottom-sheet.visible, [aria-modal="true"].visible')) return;
    show(match, user.id);
  } catch (e) {
    console.warn('[APEX] Result prompt skipped:', e);
  } finally {
    checking = false;
  }
}

function show(match, userId) {
  const name = match.opponent_name;
  const sport = getSportById(match.sport)?.name || match.sport;
  const pending = match.result_status === 'pending_confirmation';
  const claim = match.reported_winner_id === userId ? 'you won' : `${name} won`;

  const wrap = document.createElement('div');
  wrap.id = ID;
  wrap.innerHTML = `
    <div class="modal-backdrop visible" data-later></div>
    <div class="modal-dialog visible" role="dialog" aria-modal="true" aria-labelledby="result-prompt-title">
      <div class="sheet-header" style="margin-bottom: var(--space-md);">
        <div>
          <span class="label-upper" style="color: var(--accent-pressed);">MATCH RESULT</span>
          <h2 id="result-prompt-title" style="font-size: 1.25rem; margin-top: 2px;">How did your match with ${esc(name)} go?</h2>
          <p class="text-muted" style="font-size: 0.85rem; margin-top: 4px;">
            ${esc(sport)} · ${esc(formatDateLabel(match.scheduled_date))} · ${esc(match.venue)}
            ${pending ? `<br>${esc(name)} says <strong>${esc(claim)}</strong>. Is that right? If you don't answer within 48 hours, it is confirmed automatically.` : ''}
          </p>
        </div>
        <button type="button" class="sheet-close-btn" data-later aria-label="Ask me later">${icons.close}</button>
      </div>
      <div class="btn-row">
        ${pending
          ? `<button type="button" class="btn-pill btn-outline btn-block" data-answer="dispute">No, dispute</button>
             <button type="button" class="btn-pill btn-accent btn-block" data-answer="confirm">Yes, confirm</button>`
          : `<button type="button" class="btn-pill btn-accent btn-block" data-answer="${esc(userId)}">🏆 I won</button>
             <button type="button" class="btn-pill btn-outline btn-block" data-answer="${esc(match.opponent_id)}">${esc(name)} won</button>`}
      </div>
      <span class="inline-error" id="result-prompt-error" style="display: block; margin-top: 8px;"></span>
      <div class="btn-row" style="margin-top: 4px;">
        <button type="button" class="btn-pill btn-outline btn-block btn-sm" data-later>Ask me later</button>
        <button type="button" class="btn-pill btn-outline btn-block btn-sm" data-open>Didn't play? Open match</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);

  const later = () => {
    localStorage.setItem(snoozeKey(match.id), String(Date.now() + SNOOZE_MS));
    wrap.remove();
  };
  wrap.querySelectorAll('[data-later]').forEach((el) => el.addEventListener('click', later));
  wrap.querySelector('[data-open]').addEventListener('click', () => {
    later();
    window.location.hash = `#/chat/${match.id}`;
  });
  wrap.querySelectorAll('[data-answer]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const answer = btn.getAttribute('data-answer');
      const buttons = wrap.querySelectorAll('button');
      buttons.forEach((b) => (b.disabled = true));
      try {
        if (answer === 'confirm') await confirmMatchResult(match.id);
        else if (answer === 'dispute') await disputeMatchResult(match.id);
        else await reportMatchResult(match.id, { winnerId: answer });
        wrap.remove();
        showToast(answer === 'confirm' ? 'Result confirmed. Ratings updated!'
          : answer === 'dispute' ? 'Sent to APEX for review.'
            : `Result sent. Waiting for ${name} to confirm.`);
      } catch (err) {
        buttons.forEach((b) => (b.disabled = false));
        wrap.querySelector('#result-prompt-error').textContent = err.message || 'Could not save. Please try again.';
      }
    });
  });
}
