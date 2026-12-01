/**
 * Account banner: shows a suspended / banned player why they can't play,
 * above every screen. Driven by admin decisions (services/account.js).
 * Browsing, existing chats and bookings stay visible; posting, requesting
 * and booking are blocked in the services (and by the database).
 */

import { esc } from '../components.js';
import { getAccountStanding, invalidateAccountStanding } from '../services/account.js';

const ID = 'account-banner';

export async function renderAccountBanner({ force = false } = {}) {
  if (force) invalidateAccountStanding();
  const content = document.getElementById('app-content');
  if (!content) return;
  let s;
  try {
    s = await getAccountStanding({ force });
  } catch (e) {
    return;
  }
  let el = document.getElementById(ID);
  if (s.status === 'active') {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = ID;
    el.setAttribute('role', 'alert');
    content.parentNode.insertBefore(el, content);
  }
  const banned = s.status === 'banned';
  el.className = `account-banner ${banned ? 'is-banned' : 'is-suspended'}`;
  el.innerHTML = `
    <strong>${banned ? 'Your account has been banned' : 'Your account is suspended'}</strong>
    <span>${banned
      ? 'You can no longer post games, send requests or book turfs.'
      : 'You can still browse, chat in existing matches and see your bookings, but you can’t post games, send requests or book turfs right now.'}
      ${s.reason ? `<br><em>Reason: ${esc(s.reason)}</em>` : ''}</span>
    <small>Think this is a mistake? Contact APEX support.</small>`;
}
