/**
 * Announcements: in-app notifications to all players, a sport's players or
 * selected players. Push/SMS/email channels are planned.
 */

import { snapshot, mutate } from '../core/store.js';
import { esc, fmtNum } from '../core/format.js';
import { pageHeader, confirmAction, toast, notice } from '../ui/components.js';
import { SPORTS, playerSports } from '../core/domain.js';

export async function render(el, ctx) {
  const snap = await snapshot();
  const active = snap.profiles.filter((p) => p.account_status === 'active');

  el.innerHTML = `
    ${pageHeader('Announcements', 'Send an in-app notification to players')}
    ${notice('Delivered to the in-app notification bell. Push, SMS and email channels need a messaging provider and are planned. Suspended and banned players are always excluded.', 'info')}
    <section class="grid-2 grid-2-wide">
      <form class="card stack" id="bc" novalidate>
        <h2 class="card-title">Compose</h2>
        <fieldset class="radio-list"><legend>Audience</legend>
          <label><input type="radio" name="aud" value="all" checked> All active players</label>
          <label><input type="radio" name="aud" value="sport"> Players of a sport
            <select name="sport" aria-label="Sport">${SPORTS.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label>
          <label><input type="radio" name="aud" value="pick"> Selected players</label>
        </fieldset>
        <div class="pick-list" hidden>${active
          .map((p) => `<label class="check"><input type="checkbox" name="uid" value="${esc(p.id)}"> ${esc(p.full_name || p.id)}</label>`)
          .join('') || '<p class="muted small">No active players.</p>'}</div>
        <label class="field"><span>Title</span><input name="title" maxlength="120" required placeholder="e.g. New courts in Adyar"></label>
        <label class="field"><span>Message</span><textarea name="body" rows="4" maxlength="1000" required></textarea></label>
        <p class="muted small" aria-live="polite" id="aud-count"></p>
        <button class="btn btn-primary" type="submit">Review & send…</button>
      </form>
      <article class="card">
        <h2 class="card-title">Preview</h2>
        <div class="notif-preview"><strong id="pv-title">Title</strong><p id="pv-body" class="muted">Message</p></div>
      </article>
    </section>`;

  const f = el.querySelector('#bc');
  const pick = el.querySelector('.pick-list');
  const audience = () => {
    const aud = f.aud.value;
    if (aud === 'sport') return { sport: f.sport.value, list: active.filter((p) => playerSports(p).includes(f.sport.value)) };
    if (aud === 'pick') {
      const ids = [...f.querySelectorAll('[name=uid]:checked')].map((c) => c.value);
      return { userIds: ids, list: active.filter((p) => ids.includes(p.id)) };
    }
    return { list: active };
  };
  const update = () => {
    pick.hidden = f.aud.value !== 'pick';
    el.querySelector('#aud-count').textContent = `${fmtNum(audience().list.length)} recipient(s)`;
    el.querySelector('#pv-title').textContent = f.title.value || 'Title';
    el.querySelector('#pv-body').textContent = f.body.value || 'Message';
  };
  f.addEventListener('input', update);
  f.addEventListener('change', update);
  update();

  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const a = audience();
    if (f.title.value.trim().length < 3 || f.body.value.trim().length < 3) return toast('Title and message need at least 3 characters', 'bad');
    if (!a.list.length) return toast('No recipients for this audience', 'bad');
    const ok = await confirmAction({
      title: 'Send announcement',
      message: `Send “<b>${esc(f.title.value.trim())}</b>” to <b>${fmtNum(a.list.length)}</b> player(s)? This cannot be unsent.`,
      requireReason: false,
      confirmLabel: 'Send now',
      run: () => mutate((api) => api.broadcast({ title: f.title.value.trim(), body: f.body.value.trim(), sport: a.sport, userIds: a.userIds }))
    });
    if (ok !== null) {
      toast(`Sent to ${fmtNum(typeof ok === 'number' ? ok : a.list.length)} player(s)`);
      ctx.rerender();
    }
  });
}
