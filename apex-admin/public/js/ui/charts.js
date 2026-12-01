/**
 * Small SVG chart kit. Single-series by design (no legend needed: the card
 * title names the series). One brand hue, thin marks, recessive grid, rounded
 * data-ends anchored to the baseline, hover tooltips on every mark.
 */

import { esc, localDateStr } from '../core/format.js';

let tipEl = null;
function tip() {
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.className = 'chart-tip';
    tipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(tipEl);
  }
  return tipEl;
}

function showTip(evt, html) {
  const t = tip();
  t.innerHTML = html;
  t.style.display = 'block';
  const pad = 12;
  const { innerWidth: w } = window;
  const r = t.getBoundingClientRect();
  let x = evt.clientX + pad;
  if (x + r.width > w - 8) x = evt.clientX - r.width - pad;
  t.style.left = `${x}px`;
  t.style.top = `${Math.max(8, evt.clientY - r.height - pad)}px`;
}
const hideTip = () => tipEl && (tipEl.style.display = 'none');

function niceMax(v) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

/** Ranked horizontal bars – best for categorical magnitudes (sports, areas) */
export function hbars(items, { format = (v) => v.toLocaleString('en-IN'), max } = {}) {
  if (!items.length) return '<p class="chart-empty">No data yet</p>';
  const top = max || Math.max(...items.map((i) => i.value), 1);
  return `<ul class="hbars">${items
    .map(
      (i) => `<li data-tip="${esc(i.label)}: ${esc(format(i.value))}${i.sub ? ` · ${esc(i.sub)}` : ''}">
        <span class="hbar-label">${esc(i.label)}</span>
        <span class="hbar-track"><span class="hbar-fill" style="width:${Math.max(i.value ? 2 : 0, (i.value / top) * 100)}%"></span></span>
        <span class="hbar-value">${esc(format(i.value))}</span></li>`
    )
    .join('')}</ul>`;
}

/** Vertical columns over a time axis (e.g. registrations per day) */
export function columns(points, { height = 180, format = (v) => v.toLocaleString('en-IN') } = {}) {
  if (!points.length) return '<p class="chart-empty">No data yet</p>';
  const W = 640;
  const H = height;
  const m = { t: 10, r: 8, b: 24, l: 32 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const max = niceMax(Math.max(...points.map((p) => p.value), 1));
  const step = iw / points.length;
  const bw = Math.max(2, Math.min(28, step - 2)); // 2px surface gap between bars
  const ticks = [0, max / 2, max];
  const labelEvery = Math.ceil(points.length / 8);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Column chart">
    ${ticks.map((t) => { const y = m.t + ih - (t / max) * ih; return `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}"/><text class="axis" x="${m.l - 6}" y="${y + 4}" text-anchor="end">${esc(format(t))}</text>`; }).join('')}
    ${points
      .map((p, i) => {
        const h = (p.value / max) * ih;
        const x = m.l + i * step + (step - bw) / 2;
        const y = m.t + ih - h;
        const r = Math.min(4, bw / 2, h);
        const path = h > 0
          ? `M${x},${m.t + ih} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${m.t + ih} Z`
          : '';
        return `<g data-tip="${esc(p.label)}: ${esc(format(p.value))}">
          <rect class="hit" x="${m.l + i * step}" y="${m.t}" width="${step}" height="${ih}"/>
          ${path ? `<path class="bar" d="${path}"/>` : ''}
          ${i % labelEvery === 0 ? `<text class="axis" x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(p.short || p.label)}</text>` : ''}
        </g>`;
      })
      .join('')}
    <line class="baseline" x1="${m.l}" x2="${W - m.r}" y1="${m.t + ih}" y2="${m.t + ih}"/>
  </svg>`;
}

/** Line for a cumulative or continuous series, with crosshair tooltip */
export function line(points, { height = 180, format = (v) => v.toLocaleString('en-IN') } = {}) {
  if (points.length < 2) return '<p class="chart-empty">Not enough data for a trend yet</p>';
  const W = 640;
  const H = height;
  const m = { t: 10, r: 10, b: 24, l: 36 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const max = niceMax(Math.max(...points.map((p) => p.value), 1));
  const x = (i) => m.l + (i / (points.length - 1)) * iw;
  const y = (v) => m.t + ih - (v / max) * ih;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const labelEvery = Math.ceil(points.length / 7);
  const step = iw / (points.length - 1);
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Line chart">
    ${[0, max / 2, max].map((t) => `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"/><text class="axis" x="${m.l - 6}" y="${y(t) + 4}" text-anchor="end">${esc(format(t))}</text>`).join('')}
    <path class="area" d="${d} L${x(points.length - 1)},${m.t + ih} L${x(0)},${m.t + ih} Z"/>
    <path class="line" d="${d}"/>
    ${points
      .map((p, i) => `<g data-tip="${esc(p.label)}: ${esc(format(p.value))}" class="xhair">
        <rect class="hit" x="${x(i) - step / 2}" y="${m.t}" width="${step}" height="${ih}"/>
        <line class="xhair-line" x1="${x(i)}" x2="${x(i)}" y1="${m.t}" y2="${m.t + ih}"/>
        <circle class="dot" cx="${x(i)}" cy="${y(p.value)}" r="4"/>
        ${i % labelEvery === 0 ? `<text class="axis" x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(p.short || p.label)}</text>` : ''}
      </g>`)
      .join('')}
    <circle class="dot dot-end" cx="${x(points.length - 1)}" cy="${y(points[points.length - 1].value)}" r="4"/>
  </svg>`;
}

/** Wire tooltips for any [data-tip] inside root (call once per render) */
export function bindTooltips(root) {
  root.addEventListener('pointermove', (e) => {
    const el = e.target.closest('[data-tip]');
    if (el && root.contains(el)) showTip(e, esc(el.dataset.tip));
    else hideTip();
  });
  root.addEventListener('pointerleave', hideTip);
}

/** Bucket ISO timestamps into the last `days` days */
export function dailySeries(dates, days = 30) {
  const buckets = [];
  const idx = {};
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    const key = localDateStr(d);
    idx[key] = buckets.length;
    buckets.push({ key, label: d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), short: d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), value: 0 });
  }
  dates.forEach((v) => {
    if (!v) return;
    const dt = new Date(v);
    if (Number.isNaN(dt.getTime())) return;
    const key = localDateStr(dt);
    if (key in idx) buckets[idx[key]].value++;
  });
  return buckets;
}
