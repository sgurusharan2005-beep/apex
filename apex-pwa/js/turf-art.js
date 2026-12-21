/**
 * Generic court drawings shown when a venue has no photos (pure data, no
 * imports). They are labelled so nobody mistakes them for the real venue.
 */
const COURTS = {
  badminton: ['#1f7a5a', '<path d="M40 20h240v120H40zM40 36h240M40 124h240M160 20v120M112 20v120M208 20v120M40 80h72M208 80h72"/>'],
  tennis: ['#2f6fb0', '<path d="M40 20h240v120H40zM40 38h240M40 122h240M160 20v120M96 38v84M224 38v84M96 80h128"/>'],
  pickleball: ['#7a5ca8', '<path d="M60 25h200v110H60zM160 25v110M128 25v110M192 25v110M60 80h68M192 80h68"/>'],
  bowling: ['#a86b34', '<path d="M30 45h260M30 115h260M30 63h260M30 97h260"/><circle cx="252" cy="72" r="4"/><circle cx="252" cy="88" r="4"/><circle cx="264" cy="80" r="4"/><circle cx="276" cy="72" r="4"/><circle cx="276" cy="88" r="4"/><circle cx="66" cy="80" r="9"/>'],
  tabletennis: ['#245b73', '<path d="M70 40h180v80H70zM70 80h180M160 30v100"/>'],
  snooker: ['#146c43', '<path d="M50 28h220v104H50zM100 28v104"/><circle cx="100" cy="80" r="16"/><circle cx="52" cy="30" r="5"/><circle cx="160" cy="30" r="5"/><circle cx="268" cy="30" r="5"/><circle cx="52" cy="130" r="5"/><circle cx="160" cy="130" r="5"/><circle cx="268" cy="130" r="5"/>']
};

export function turfArt(sportId) {
  const [fill, lines] = COURTS[sportId] || COURTS.badminton;
  return `<svg class="turf-art" viewBox="0 0 320 160" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Illustration of a court, not a photo of this venue"><rect width="320" height="160" fill="${fill}"/><g fill="none" stroke="#fff" stroke-width="2.5" opacity="0.85">${lines}</g></svg>`;
}
