/**
 * Price-per-hour bands for the venue filter (pure data, no imports).
 */
export const PRICE_BANDS = [
  { id: 'under-300', label: 'Under ₹300', test: (price) => price < 300 },
  { id: '300-500', label: '₹300–500', test: (price) => price >= 300 && price <= 500 },
  { id: 'over-500', label: 'Over ₹500', test: (price) => price > 500 }
];

/** 'all' (or an unknown id) matches every price. */
export function matchesPriceBand(price, bandId) {
  const band = PRICE_BANDS.find((b) => b.id === bandId);
  return band ? band.test(Number(price)) : true;
}

/** What a venue charges per hour for a sport; its headline price for 'all'. */
export function priceFor(turf, sport) {
  return Number(turf.sportsDetails?.[sport]?.pricePerHour) || turf.pricePerHour;
}
