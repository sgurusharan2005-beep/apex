// Static reference data + mock opponents. Replace MOCK_PLAYERS with a real API later.
export const SPORTS = [
  { id: 'badminton', label: 'Badminton', icon: '🏸' },
  { id: 'tennis', label: 'Tennis', icon: '🎾' },
  { id: 'basketball', label: 'Basketball', icon: '🏀' },
  { id: 'tabletennis', label: 'Table Tennis', icon: '🏓' },
  { id: 'football', label: 'Football', icon: '⚽' },
  { id: 'bowling', label: 'Bowling', icon: '🎳' }
];

// Starting rating per self-declared skill level (chess-inspired Elo).
export const SKILLS = [
  { id: 'beginner', label: 'Beginner', rating: 900 },
  { id: 'intermediate', label: 'Intermediate', rating: 1200 },
  { id: 'advanced', label: 'Advanced', rating: 1500 }
];

// Placeholder localities with rough x/y "km" coordinates for distance maths.
// TODO: swap for real geolocation (navigator.geolocation) + a places API.
export const PLACES = [
  { id: 'guindy', label: 'Guindy', x: 0, y: 0 },
  { id: 'adyar', label: 'Adyar', x: 3, y: -4 },
  { id: 'tnagar', label: 'T. Nagar', x: -2, y: -3 },
  { id: 'velachery', label: 'Velachery', x: 4, y: -2 },
  { id: 'anna-nagar', label: 'Anna Nagar', x: -5, y: 7 }
];

export const TIMES = [
  { id: 'morning', label: 'Morning', hint: '6–9 AM' },
  { id: 'evening', label: 'Evening', hint: '5–8 PM' },
  { id: 'night', label: 'Night', hint: '8–10 PM' },
  { id: 'weekend', label: 'Weekend', hint: 'Sat–Sun' }
];

const names = ['Arjun', 'Priya', 'Karthik', 'Divya', 'Rahul', 'Sneha', 'Vikram', 'Ananya', 'Imran', 'Meera', 'Sanjay', 'Kavya', 'Rohit', 'Nisha', 'Dev', 'Lakshmi'];

// Deterministic pseudo-random so the demo is stable between reloads.
function rng(seed) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

export const MOCK_PLAYERS = (() => {
  const r = rng(42);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  return names.map((name, i) => ({
    id: 'p' + i,
    name,
    sports: [pick(SPORTS).id, pick(SPORTS).id],
    rating: 800 + Math.round(r() * 900),
    place: pick(PLACES).id,
    times: [pick(TIMES).id, pick(TIMES).id],
    games: 5 + Math.floor(r() * 80)
  }));
})();
