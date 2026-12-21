/**
 * Reusable admin UI building blocks (no framework).
 */

import { esc, humanize, downloadCsv, initials } from '../core/format.js';
import { icon } from './icons.js';

// ---------------------------------------------------------------- states
export const loading = (label = 'Loading…') =>
  `<div class="state" role="status"><span class="spinner" aria-hidden="true"></span><span>${esc(label)}</span></div>`;

export const empty = (title, hint = '') =>
  `<div class="state state-empty">${icon('info', 22)}<strong>${esc(title)}</strong>${hint ? `<span>${esc(hint)}</span>` : ''}</div>`;

export const errorState = (err) =>
  `<div class="state state-error" role="alert">${icon('alert', 22)}<strong>Couldn't load this page</strong><span>${esc(err?.message || err)}</span>
   <button class="btn btn-sm" data-action="retry">${icon('refresh', 15)} Retry</button></div>`;

// ---------------------------------------------------------------- bits
const BADGE_TONES = {
  active: 'ok', open: 'info', confirmed: 'ok', completed: 'ok', accepted: 'ok', approved: 'ok', resolved: 'ok', live: 'ok', ok: 'ok',
  pending: 'warn', pending_confirmation: 'warn', pending_review: 'warn', pending_payment: 'warn', draft: 'muted', checked_in: 'info', no_show: 'bad', investigating: 'warn', suspended: 'warn', medium: 'warn', warn: 'warn', planned: 'muted',
  cancelled: 'muted', expired: 'muted', declined: 'muted', dismissed: 'muted', none: 'muted', low: 'muted', matched: 'info',
  bad: 'bad', info: 'info', muted: 'muted', banned: 'bad', disputed: 'bad', rejected: 'bad', high: 'bad', critical: 'bad', fail: 'bad'
};

export function badge(value, label) {
  const tone = BADGE_TONES[value] || 'muted';
  return `<span class="badge badge-${tone}">${esc(label || humanize(value))}</span>`;
}

export function avatar(name, url, size = 32) {
  const safe = url && /^(https:|data:image\/)/.test(url) ? url : null;
  return safe
    ? `<img class="avatar" src="${esc(safe)}" alt="" width="${size}" height="${size}" loading="lazy">`
    : `<span class="avatar avatar-fallback" style="width:${size}px;height:${size}px" aria-hidden="true">${esc(initials(name))}</span>`;
}

export function kpi({ label, value, hint = '', tone = '' }) {
  return `<div class="kpi ${tone ? `kpi-${tone}` : ''}"><span class="kpi-label">${esc(label)}</span><strong class="kpi-value">${esc(value)}</strong>${hint ? `<span class="kpi-hint">${esc(hint)}</span>` : ''}</div>`;
}

export function pageHeader(title, subtitle = '', actions = '') {
  return `<header class="page-head"><div><h1>${esc(title)}</h1>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div><div class="page-actions">${actions}</div></header>`;
}

export function notice(text, tone = 'info') {
  return `<div class="notice notice-${tone}">${icon(tone === 'warn' ? 'alert' : 'info', 16)}<span>${text}</span></div>`;
}

export function tabs(id, items, active) {
  return `<div class="tabs" role="tablist" data-tabs="${esc(id)}">${items
    .map((t) => `<button role="tab" class="tab ${t.id === active ? 'is-active' : ''}" aria-selected="${t.id === active}" data-tab="${esc(t.id)}">${esc(t.label)}${t.count !== undefined ? ` <span class="tab-count">${esc(t.count)}</span>` : ''}</button>`)
    .join('')}</div>`;
}

// ---------------------------------------------------------------- toast
export function toast(message, tone = 'ok') {
  let host = document.getElementById('toasts');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toasts';
    host.className = 'toasts';
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${tone}`;
  el.setAttribute('role', tone === 'bad' ? 'alert' : 'status');
  el.innerHTML = `${icon(tone === 'bad' ? 'alert' : 'check', 16)}<span>${esc(message)}</span>`;
  host.appendChild(el);
  setTimeout(() => el.classList.add('out'), 3800);
  setTimeout(() => el.remove(), 4200);
}

// ---------------------------------------------------------------- modal
/**
 * Generic modal. `body` is HTML; `onSubmit(form)` may throw to keep it open
 * (the error is shown inline). Resolves with onSubmit's return or null.
 */
export function modal({ title, body, submitLabel = 'Save', danger = false, wide = false, onSubmit, hideSubmit = false }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `
      <form class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title" novalidate>
        <header class="modal-head"><h2 id="modal-title">${esc(title)}</h2>
          <button type="button" class="icon-btn" data-close aria-label="Close">${icon('x')}</button></header>
        <div class="modal-body">${body}<p class="form-error" role="alert" hidden></p></div>
        <footer class="modal-foot">
          <button type="button" class="btn btn-ghost" data-close>${hideSubmit ? 'Close' : 'Cancel'}</button>
          ${hideSubmit ? '' : `<button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${esc(submitLabel)}</button>`}
        </footer>
      </form>`;
    document.body.appendChild(wrap);
    const form = wrap.querySelector('form');
    const errEl = wrap.querySelector('.form-error');
    const close = (val) => {
      wrap.remove();
      document.removeEventListener('keydown', onKey);
      prevFocus?.focus?.();
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
    };
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('mousedown', (e) => {
      if (e.target === wrap) close(null);
    });
    wrap.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => close(null)));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!onSubmit) return close(true);
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      errEl.hidden = true;
      try {
        const res = await onSubmit(form);
        close(res === undefined ? true : res);
      } catch (err) {
        errEl.textContent = err.message || String(err);
        errEl.hidden = false;
        btn.disabled = false;
      }
    });
    const first = form.querySelector('input:not([type=hidden]),select,textarea') || form.querySelector('[type=submit]');
    setTimeout(() => first?.focus(), 30);
  });
}

/**
 * Sensitive-action confirmation. Optionally requires a written reason
 * (min 5 chars, sent to the server and stored in the audit log) and/or the
 * admin to type a confirmation word for destructive actions.
 */
export function confirmAction({ title, message, confirmLabel = 'Confirm', danger = false, requireReason = true, reasonLabel = 'Reason (stored in the audit log)', typeToConfirm = null, run }) {
  const body = `
    <p class="modal-text">${message}</p>
    ${requireReason ? `<label class="field"><span>${esc(reasonLabel)}</span><textarea name="reason" rows="3" minlength="5" maxlength="1000" required placeholder="Minimum 5 characters"></textarea></label>` : ''}
    ${typeToConfirm ? `<label class="field"><span>Type <strong>${esc(typeToConfirm)}</strong> to confirm</span><input name="typed" autocomplete="off" required></label>` : ''}`;
  return modal({
    title,
    body,
    submitLabel: confirmLabel,
    danger,
    onSubmit: async (form) => {
      const reason = form.reason?.value.trim() || '';
      if (requireReason && reason.length < 5) throw new Error('Please give a reason of at least 5 characters.');
      if (typeToConfirm && form.typed.value.trim() !== typeToConfirm) throw new Error(`Type ${typeToConfirm} exactly to confirm.`);
      return (await run(reason)) ?? true;
    }
  });
}

// ---------------------------------------------------------------- data table
/**
 * Client-side data table with search, select filters, sorting, pagination
 * and CSV export. Columns: { key, label, render?(row), sort?(row), csv?(row), cls? }
 */
export function createTable(host, { id, columns, rows, searchKeys = [], filters = [], pageSize = 15, onRowClick, exportName, emptyTitle = 'Nothing here yet', emptyHint = '', initialSort = null }) {
  const st = { q: '', page: 1, sort: initialSort || null, filters: Object.fromEntries(filters.map((f) => [f.key, f.value || ''])) };

  function filtered() {
    const q = st.q.trim().toLowerCase();
    let out = rows.filter((r) => {
      for (const f of filters) {
        const v = st.filters[f.key];
        if (v && !(f.match ? f.match(r, v) : String(r[f.key]) === v)) return false;
      }
      if (!q) return true;
      return searchKeys.some((k) => String(typeof k === 'function' ? k(r) : r[k] ?? '').toLowerCase().includes(q));
    });
    if (st.sort) {
      const col = columns.find((c) => c.key === st.sort.key);
      const val = (r) => (col?.sort ? col.sort(r) : r[st.sort.key]);
      out = [...out].sort((a, b) => {
        const x = val(a);
        const y = val(b);
        const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), undefined, { numeric: true });
        return st.sort.dir === 'asc' ? cmp : -cmp;
      });
    }
    return out;
  }

  function render() {
    const list = filtered();
    const pages = Math.max(1, Math.ceil(list.length / pageSize));
    st.page = Math.min(st.page, pages);
    const slice = list.slice((st.page - 1) * pageSize, st.page * pageSize);
    host.querySelector('.dt-body').innerHTML = slice.length
      ? `<table class="dt"><thead><tr>${columns
          .map((c) => {
            const sorted = st.sort?.key === c.key ? st.sort.dir : null;
            return c.nosort
              ? `<th class="${c.cls || ''}">${esc(c.label)}</th>`
              : `<th class="${c.cls || ''}" aria-sort="${sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'}"><button class="th-sort" data-sort="${esc(c.key)}">${esc(c.label)}<span class="sort-ind">${sorted === 'asc' ? '▲' : sorted === 'desc' ? '▼' : ''}</span></button></th>`;
          })
          .join('')}</tr></thead><tbody>${slice
          .map((r, i) => `<tr data-row="${(st.page - 1) * pageSize + i}" ${onRowClick ? 'class="is-clickable" tabindex="0"' : ''}>${columns.map((c) => `<td class="${c.cls || ''}" data-label="${esc(c.label)}">${c.render ? c.render(r) : esc(r[c.key] ?? '—')}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`
      : empty(st.q || Object.values(st.filters).some(Boolean) ? 'No results match these filters' : emptyTitle, emptyHint);
    host.querySelector('.dt-foot').innerHTML = list.length
      ? `<span>${list.length.toLocaleString('en-IN')} row${list.length === 1 ? '' : 's'}</span>
         <div class="pager"><button class="btn btn-sm btn-ghost" data-page="prev" ${st.page <= 1 ? 'disabled' : ''}>Prev</button>
         <span>Page ${st.page} / ${pages}</span>
         <button class="btn btn-sm btn-ghost" data-page="next" ${st.page >= pages ? 'disabled' : ''}>Next</button></div>`
      : '';
    host._current = list;
  }

  host.innerHTML = `
    <div class="dt-toolbar">
      ${searchKeys.length ? `<label class="search">${icon('search', 16)}<input type="search" placeholder="Search…" aria-label="Search ${esc(id)}"></label>` : '<span></span>'}
      <div class="dt-filters">${filters
        .map((f) => `<select data-filter="${esc(f.key)}" aria-label="${esc(f.label)}"><option value="">${esc(f.label)}: All</option>${f.options.map((o) => `<option value="${esc(o.value)}" ${o.value === st.filters[f.key] ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`)
        .join('')}
        ${exportName ? `<button class="btn btn-sm" data-export>${icon('download', 15)} CSV</button>` : ''}</div>
    </div>
    <div class="dt-body"></div>
    <div class="dt-foot"></div>`;

  host.querySelector('input[type=search]')?.addEventListener('input', (e) => {
    st.q = e.target.value;
    st.page = 1;
    render();
  });
  host.querySelectorAll('[data-filter]').forEach((s) =>
    s.addEventListener('change', () => {
      st.filters[s.dataset.filter] = s.value;
      st.page = 1;
      render();
    })
  );
  host.querySelector('[data-export]')?.addEventListener('click', () => {
    const cols = columns.filter((c) => !c.noexport);
    downloadCsv(`${exportName}-${new Date().toISOString().slice(0, 10)}.csv`, cols, host._current || []);
  });
  host.addEventListener('click', (e) => {
    const sortBtn = e.target.closest('[data-sort]');
    if (sortBtn) {
      const key = sortBtn.dataset.sort;
      st.sort = st.sort?.key === key ? { key, dir: st.sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' };
      return render();
    }
    const pg = e.target.closest('[data-page]');
    if (pg) {
      st.page += pg.dataset.page === 'next' ? 1 : -1;
      return render();
    }
    if (onRowClick && !e.target.closest('button,a,select,input')) {
      const tr = e.target.closest('tr[data-row]');
      if (tr) onRowClick(host._current[Number(tr.dataset.row)]);
    }
  });
  host.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && onRowClick) {
      const tr = e.target.closest('tr[data-row]');
      if (tr) onRowClick(host._current[Number(tr.dataset.row)]);
    }
  });
  render();
  return { render, getRows: () => host._current || [] };
}
