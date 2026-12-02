/**
 * APEX Reusable UI Components
 * 
 * - Loading Skeletons
 * - Empty States (with action button)
 * - Error States (with "Try again" button and "updated earlier" indicator)
 * - Circular Check Mark
 * - Initials Avatar (NO fake or placeholder images!)
 */

import { icons } from './icons.js';

/**
 * Escape HTML to prevent XSS
 */
/**
 * URL of the Partner Portal relative to the player app. In the deployed
 * bundle it lives in ./apex-partner/; the multi-app dev server serves the
 * player app at /apex-pwa/ with the portal beside it.
 */
export function partnerPortalUrl() {
  const path = (typeof location !== 'undefined' && location.pathname) || '/';
  return path.includes('/apex-pwa/') ? '../apex-partner/' : './apex-partner/';
}

export function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

/**
 * Today's date as YYYY-MM-DD in the user's LOCAL timezone
 * (toISOString() is UTC and can be off by a day, e.g. early morning in IST)
 */
export function localDateStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Human-friendly date label: "Today", "Tomorrow", or "Sat, 30 Nov"
 */
export function formatDateLabel(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || '';
  const today = localDateStr();
  const tomorrow = localDateStr(new Date(Date.now() + 86400000));
  if (dateStr === today) return 'Today';
  if (dateStr === tomorrow) return 'Tomorrow';
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * Short, readable time-slot label: "Evening (5:00 – 8:00 PM)" -> "Evening · 5–8 PM"
 */
export function formatSlotLabel(slot) {
  if (!slot) return '';
  const m = String(slot).match(/^(\w+)\s*\((\d+):00\s*–\s*(\d+):00\s*(AM|PM)\)$/);
  return m ? `${m[1]} · ${m[2]}–${m[3]} ${m[4]}` : String(slot);
}

/**
 * Render loading skeleton list
 */
export function renderSkeletonList(count = 3, type = 'card') {
  let html = `<div class="skeleton-container" aria-busy="true" aria-label="Loading content">`;
  for (let i = 0; i < count; i++) {
    if (type === 'card') {
      html += `<div class="skeleton skeleton-card"></div>`;
    } else {
      html += `
        <div class="card skeleton-container" style="gap: 8px;">
          <div class="skeleton skeleton-title"></div>
          <div class="skeleton skeleton-text"></div>
        </div>`;
    }
  }
  html += `</div>`;
  return html;
}

/**
 * Render empty state with clean line-art aesthetic
 */
export function renderEmptyState({
  title = 'Nothing here yet',
  message = 'Check back later or take the first step.',
  actionLabel = null,
  actionId = 'empty-action-btn',
  icon = icons.alert
}) {
  return `
    <div class="empty-state">
      <div class="empty-state-icon">${icon}</div>
      <h3>${esc(title)}</h3>
      <p class="text-muted">${esc(message)}</p>
      ${actionLabel ? `
        <button id="${esc(actionId)}" class="btn-pill btn-sm" style="margin-top: 8px;">
          ${icons.plus}
          <span>${esc(actionLabel)}</span>
        </button>
      ` : ''}
    </div>`;
}

/**
 * Render error state with "Try again" button
 * Supports "updated earlier" cached state notice
 */
export function renderErrorState({
  message = 'Unable to fetch data.',
  onRetryId = 'retry-btn',
  isCached = false,
  cachedAt = null
}) {
  const cachedNotice = isCached && cachedAt ? `
    <div style="font-size: 0.8rem; color: var(--muted); margin-top: 4px;">
      Showing data updated earlier (${new Date(cachedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})
    </div>
  ` : '';

  return `
    <div class="error-state">
      <div style="color: var(--error);">${icons.alert}</div>
      <p>${esc(message)}</p>
      ${cachedNotice}
      <button id="${esc(onRetryId)}" class="btn-pill btn-outline btn-sm" style="margin-top: 6px;">
        ${icons.refresh}
        <span>Try again</span>
      </button>
    </div>`;
}

/**
 * Green circular check mark for success and confirmed states
 */
export function renderCheckMark(size = 24) {
  return `
    <span class="check-circle" style="width: ${size}px; height: ${size}px;" title="Confirmed">
      ${icons.check}
    </span>`;
}

/**
 * Circular SVG completion progress ring (shared by Player & Partner wizards)
 */
export function renderProgressRing({ percent = 0, radius = 45 } = {}) {
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  const is100 = clamped >= 100;
  const circumference = Number((2 * Math.PI * radius).toFixed(2));
  const strokeOffset = Number((circumference - (circumference * clamped) / 100).toFixed(2));

  return `
    <div class="progress-ring-wrap">
      <svg class="progress-ring-svg" viewBox="0 0 100 100">
        <circle class="progress-ring-track" cx="50" cy="50" r="${radius}" />
        <circle
          class="progress-ring-indicator"
          cx="50"
          cy="50"
          r="${radius}"
          style="stroke-dasharray: ${circumference}; stroke-dashoffset: ${strokeOffset};"
        />
      </svg>
      <div class="progress-ring-center">
        ${is100 ? renderCheckMark(28) : `<span class="progress-percent">${clamped}%</span>`}
      </div>
    </div>`;
}

/**
 * Compress an image File on-device to JPEG under maxBytes
 */
export function compressImageFile(file, { maxWidth = 1080, maxHeight = 1080, squareCrop = false, quality = 0.84, maxBytes = 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = (event) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let sx = 0, sy = 0, sw = img.width, sh = img.height;
        let tw = img.width, th = img.height;

        if (squareCrop) {
          const minDim = Math.min(img.width, img.height);
          sx = (img.width - minDim) / 2;
          sy = (img.height - minDim) / 2;
          sw = minDim;
          sh = minDim;
          tw = Math.min(maxWidth, minDim);
          th = tw;
        } else {
          const ratio = Math.min(1, maxWidth / img.width, maxHeight / img.height);
          tw = Math.max(1, Math.round(img.width * ratio));
          th = Math.max(1, Math.round(img.height * ratio));
        }

        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th);

        const tryEncode = (q) => {
          canvas.toBlob((blob) => {
            if (!blob) return reject(new Error('Could not compress image.'));
            if (blob.size <= maxBytes || q <= 0.45) {
              resolve(blob);
            } else {
              tryEncode(Number((q - 0.12).toFixed(2)));
            }
          }, 'image/jpeg', q);
        };
        tryEncode(quality);
      };
      img.src = event.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Render Initials Avatar (NO fake photo images)
 * Photo is rendered ONLY if an uploaded URL is provided
 */
export function renderAvatar(options = {}) {
  const { name = 'Player', photoUrl = null, size = 44 } = options || {};
  if (photoUrl && typeof photoUrl === 'string' && photoUrl.trim() !== '') {
    return `<img src="${esc(photoUrl)}" alt="${esc(name)}" class="avatar-img" style="width: ${size}px; height: ${size}px;" loading="lazy">`;
  }

  const cleanName = (name || 'P').trim();
  const parts = cleanName.split(/\s+/);
  const initials = parts.length > 1
    ? (parts[0][0] + parts[1][0]).toUpperCase()
    : cleanName.slice(0, 2).toUpperCase();

  return `
    <div class="initials-avatar" style="width: ${size}px; height: ${size}px; font-size: ${Math.round(size * 0.38)}px;" aria-label="${esc(cleanName)}">
      ${esc(initials)}
    </div>`;
}
