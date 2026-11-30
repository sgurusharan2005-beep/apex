/**
 * APEX Demo Data Tools (demo mode only — excluded from the production bundle)
 *
 * - loadSampleGames(): creates two sample players and a handful of open posts so
 *   the app looks alive during a demo. The sample players use the demo numbers
 *   +91 90000 00009 (Arjun) and +91 90000 00010 (Priya), so you can sign in as
 *   them (OTP 123456) to accept requests and play out the full flow.
 * - resetDemoData(): wipes all locally stored APEX demo data.
 */

import { seedRatingsFromExperience, calculateProfileCompletion } from './auth.js';
import { localDateStr } from './components.js';

const SAMPLE_PLAYERS = [
  {
    id: 'test-user-919000000009',
    phone: '+919000000009',
    full_name: 'Arjun Reddy',
    age: 24,
    color: '#5BC87A',
    sports_experience: [
      { sport: 'badminton', level: 'intermediate', years: '3-5' },
      { sport: 'tennis', level: 'beginner', years: 'under_1' },
      { sport: 'tabletennis', level: 'advanced', years: '5_plus' }
    ]
  },
  {
    id: 'test-user-919000000010',
    phone: '+919000000010',
    full_name: 'Priya Sharma',
    age: 26,
    color: '#111512',
    sports_experience: [
      { sport: 'badminton', level: 'advanced', years: '5_plus' },
      { sport: 'pickleball', level: 'intermediate', years: '1-3' },
      { sport: 'snooker', level: 'beginner', years: '1-3' },
      { sport: 'bowling', level: 'intermediate', years: '3-5' }
    ]
  }
];

function initialsAvatar(name, bg) {
  const initials = name.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();
  const fg = bg === '#111512' ? '#5BC87A' : '#111512';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160"><rect width="160" height="160" fill="${bg}"/><text x="80" y="100" font-family="Arial,sans-serif" font-size="64" font-weight="700" text-anchor="middle" fill="${fg}">${initials}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function readList(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || '[]');
  } catch (e) {
    return [];
  }
}

export function loadSampleGames() {
  const today = localDateStr();
  const tomorrow = localDateStr(new Date(Date.now() + 86400000));
  const dayAfter = localDateStr(new Date(Date.now() + 2 * 86400000));

  const profiles = {};
  SAMPLE_PLAYERS.forEach((p) => {
    const existingRaw = localStorage.getItem(`apex_profile_${p.id}`);
    if (existingRaw) {
      profiles[p.id] = JSON.parse(existingRaw);
      return;
    }
    const profile = {
      id: p.id,
      phone: p.phone,
      full_name: p.full_name,
      age: p.age,
      photo_url: initialsAvatar(p.full_name, p.color),
      sports_experience: p.sports_experience,
      sports_ratings: seedRatingsFromExperience(p.sports_experience)
    };
    profile.completion_percentage = calculateProfileCompletion(profile);
    localStorage.setItem(`apex_profile_${p.id}`, JSON.stringify(profile));
    profiles[p.id] = profile;
  });

  const [arjun, priya] = SAMPLE_PLAYERS.map((p) => profiles[p.id]);
  const now = Date.now();
  const samplePosts = [
    { poster: arjun, sport: 'badminton', skill_level: 'intermediate', place: 'Adyar Indoor Stadium', scheduled_date: today, time_slot: 'Evening (5:00 – 8:00 PM)', note: 'Singles, 3 games. I have shuttles.' },
    { poster: priya, sport: 'badminton', skill_level: 'advanced', place: 'Guindy Sports Club', scheduled_date: tomorrow, time_slot: 'Morning (6:00 – 9:00 AM)', note: 'Looking for a competitive rally partner.' },
    { poster: arjun, sport: 'tennis', skill_level: 'beginner', place: 'Anna Nagar Tennis Court', scheduled_date: tomorrow, time_slot: 'Evening (5:00 – 8:00 PM)', note: 'Casual hit, happy to learn.' },
    { poster: priya, sport: 'pickleball', skill_level: 'intermediate', place: 'Velachery Paddle Hub', scheduled_date: today, time_slot: 'Night (8:00 – 10:00 PM)', note: '' },
    { poster: arjun, sport: 'tabletennis', skill_level: 'advanced', place: 'T. Nagar TT Academy', scheduled_date: dayAfter, time_slot: 'Afternoon (2:00 – 5:00 PM)', note: 'Best of 5.' },
    { poster: priya, sport: 'bowling', skill_level: 'intermediate', place: 'Strike & Spare Bowling Alley', scheduled_date: dayAfter, time_slot: 'Morning (6:00 – 9:00 AM)', note: '3 games 10-pin match, casual or competitive.' },
    { poster: priya, sport: 'snooker', skill_level: 'beginner', place: 'Cue Masters, Adyar', scheduled_date: tomorrow, time_slot: 'Night (8:00 – 10:00 PM)', note: '' }
  ];

  const posts = readList('apex_local_posts');
  let added = 0;
  samplePosts.forEach((sp, i) => {
    const duplicate = posts.some(
      (p) => p.user_id === sp.poster.id && p.sport === sp.sport && p.place === sp.place && p.status === 'open'
    );
    if (duplicate) return;
    posts.push({
      id: `post-sample-${now}-${i}`,
      user_id: sp.poster.id,
      sport: sp.sport,
      skill_level: sp.skill_level,
      place: sp.place,
      scheduled_date: sp.scheduled_date,
      time_slot: sp.time_slot,
      note: sp.note,
      status: 'open',
      created_at: new Date(now - i * 7 * 60000).toISOString(),
      updated_at: new Date(now - i * 7 * 60000).toISOString(),
      poster_name: sp.poster.full_name,
      poster_photo: sp.poster.photo_url,
      poster_rating: sp.poster.sports_ratings?.[sp.sport] || 1000
    });
    added++;
  });
  localStorage.setItem('apex_local_posts', JSON.stringify(posts));
  return added;
}

export function resetDemoData() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith('apex_') && k !== 'apex_demo_auth') keys.push(k);
  }
  keys.forEach((k) => localStorage.removeItem(k));
  try { sessionStorage.clear(); } catch (e) {}
  return keys.length;
}
