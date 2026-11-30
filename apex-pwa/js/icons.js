/**
 * APEX 2px Outline SVG Icons
 * Minimalist line-art aesthetic: stroke="currentColor" stroke-width="2" fill="none"
 */

export const icons = {
  // Navigation
  home: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-4v6H4a1 1 0 0 1-1-1v-9.5z"/>
    </svg>`,

  matches: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9"/>
      <path d="M12 7v5l3 3"/>
      <path d="M7 3.5l1.5 2M17 3.5l-1.5 2"/>
    </svg>`,

  chat: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <path d="M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 0 1-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"/>
      <circle cx="8.5" cy="12" r="1" fill="currentColor"/>
      <circle cx="12" cy="12" r="1" fill="currentColor"/>
      <circle cx="15.5" cy="12" r="1" fill="currentColor"/>
    </svg>`,

  profile: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <circle cx="12" cy="7" r="4"/>
      <path d="M4 20c0-4 4-6 8-6s8 2 8 6"/>
    </svg>`,

  // Actions & status
  plus: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <line x1="12" y1="5" x2="12" y2="19"/>
      <line x1="5" y1="12" x2="19" y2="12"/>
    </svg>`,

  close: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <line x1="18" y1="6" x2="6" y2="18"/>
      <line x1="6" y1="6" x2="18" y2="18"/>
    </svg>`,

  check: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <polyline points="20 6 9 17 4 12"/>
    </svg>`,

  refresh: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <path d="M23 4v6h-6"/>
      <path d="M1 20v-6h6"/>
      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
    </svg>`,

  alert: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="10"/>
      <line x1="12" y1="8" x2="12" y2="12"/>
      <line x1="12" y1="16" x2="12.01" y2="16"/>
    </svg>`,

  clock: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9"/>
      <polyline points="12 6 12 12 15 15"/>
    </svg>`,

  pin: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <path d="M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11z"/>
      <circle cx="12" cy="10" r="2.5"/>
    </svg>`,

  filter: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>
    </svg>`,

  chevronRight: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <polyline points="9 18 15 12 9 6"/>
    </svg>`,

  chevronLeft: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <polyline points="15 18 9 12 15 6"/>
    </svg>`,

  share: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <circle cx="18" cy="5" r="3"/>
      <circle cx="6" cy="12" r="3"/>
      <circle cx="18" cy="19" r="3"/>
      <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/>
      <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>
    </svg>`,

  // 2px Outline Line-Art Icons for Sports
  badminton: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <path d="M12 3a4 4 0 0 0-4 4c0 2 1.5 3.5 3 4l-5 9 1 1 9-5c.5 1.5 2 3 4 3a4 4 0 0 0 4-4c0-2.2-2.5-5.5-7-8"/>
      <line x1="8" y1="7" x2="16" y2="7"/>
      <line x1="12" y1="3" x2="12" y2="11"/>
    </svg>`,

  tennis: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9"/>
      <path d="M4.5 7.5c3.5 2 4.5 7 4.5 12"/>
      <path d="M19.5 16.5c-3.5-2-4.5-7-4.5-12"/>
    </svg>`,

  pickleball: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9"/>
      <circle cx="9" cy="9" r="1" fill="currentColor"/>
      <circle cx="15" cy="9" r="1" fill="currentColor"/>
      <circle cx="12" cy="12" r="1" fill="currentColor"/>
      <circle cx="9" cy="15" r="1" fill="currentColor"/>
      <circle cx="15" cy="15" r="1" fill="currentColor"/>
    </svg>`,

  bowling: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <circle cx="7.5" cy="14.5" r="5.5"/>
      <circle cx="6" cy="13" r="0.8" fill="currentColor"/>
      <circle cx="8" cy="12" r="0.8" fill="currentColor"/>
      <circle cx="7" cy="15" r="0.8" fill="currentColor"/>
      <path d="M17 3a2 2 0 0 1 2 2c0 1.2-.6 2.3-1 3.5l1 8.5a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2l1-8.5c-.4-1.2-1-2.3-1-3.5a2 2 0 0 1 2-2z"/>
      <line x1="14.5" y1="8" x2="18.5" y2="8"/>
      <line x1="14.5" y1="10" x2="18.5" y2="10"/>
    </svg>`,

  squash: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <ellipse cx="9" cy="8" rx="5" ry="6.5" transform="rotate(-25 9 8)"/>
      <line x1="11.5" y1="13.5" x2="15.5" y2="21"/>
      <line x1="21" y1="3" x2="21" y2="21"/>
      <circle cx="17" cy="9" r="2" fill="currentColor"/>
    </svg>`,

  tabletennis: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <circle cx="11" cy="10" r="7"/>
      <line x1="16" y1="15" x2="20" y2="19"/>
      <circle cx="19" cy="7" r="2"/>
    </svg>`,

  snooker: `
    <svg class="icon-2px" viewBox="0 0 24 24">
      <circle cx="8" cy="9" r="3.5"/>
      <circle cx="15" cy="9" r="3.5"/>
      <circle cx="11.5" cy="15" r="3.5"/>
      <line x1="3" y1="21" x2="8" y2="18"/>
    </svg>`
};

/**
 * Returns raw SVG icon HTML or fallback
 */
export function getIcon(name) {
  return icons[name] || icons.alert;
}
