/**
 * APEX Shared Sports Configuration
 * Single source of truth across the entire app.
 * Adding or updating a sport requires editing ONLY this file.
 */

import { icons } from './icons.js';

export const SPORTS = [
  {
    id: 'badminton',
    name: 'Badminton',
    format: '1v1 Singles',
    defaultRating: 1000,
    icon: icons.badminton,
    iconKey: 'badminton',
    description: 'Fast-paced indoor court singles play.'
  },
  {
    id: 'tennis',
    name: 'Tennis',
    format: '1v1 Singles',
    defaultRating: 1000,
    icon: icons.tennis,
    iconKey: 'tennis',
    description: 'Full court singles rally and match play.'
  },
  {
    id: 'pickleball',
    name: 'Pickleball',
    format: '1v1 Singles',
    defaultRating: 1000,
    icon: icons.pickleball,
    iconKey: 'pickleball',
    description: 'Dynamic paddle singles game.'
  },
  {
    id: 'cricket',
    name: 'Cricket',
    format: '1v1 Practice / Nets',
    defaultRating: 1000,
    icon: icons.cricket,
    iconKey: 'cricket',
    description: '1v1 nets practice: batsman vs bowler duel.'
  },
  {
    id: 'tabletennis',
    name: 'Table Tennis',
    format: '1v1 Singles',
    defaultRating: 1000,
    icon: icons.tabletennis,
    iconKey: 'tabletennis',
    description: 'Rapid ping pong singles rally.'
  },
  {
    id: 'snooker',
    name: 'Snooker',
    format: '1v1 Frame',
    defaultRating: 1000,
    icon: icons.snooker,
    iconKey: 'snooker',
    description: 'Tactical cue cueing & potting match.'
  }
];

/**
 * Get all available sports
 */
export function getAllSports() {
  return SPORTS;
}

/**
 * Look up a sport by ID
 */
export function getSportById(id) {
  if (!id) return null;
  return SPORTS.find((s) => s.id.toLowerCase() === id.toLowerCase()) || null;
}

/**
 * Skill levels list used across profile setup and post creation
 */
export const SKILL_LEVELS = [
  { id: 'beginner', label: 'Beginner', ratingOffset: -100 },
  { id: 'intermediate', label: 'Intermediate', ratingOffset: 0 },
  { id: 'advanced', label: 'Advanced', ratingOffset: 200 }
];

export function getSkillById(id) {
  return SKILL_LEVELS.find((s) => s.id === id) || SKILL_LEVELS[0];
}

/**
 * Time slots used for posting games and agreeing match times
 */
export const TIME_SLOTS = [
  { id: 'Morning (6:00 – 9:00 AM)', label: 'Morning · 6–9 AM' },
  { id: 'Afternoon (2:00 – 5:00 PM)', label: 'Afternoon · 2–5 PM' },
  { id: 'Evening (5:00 – 8:00 PM)', label: 'Evening · 5–8 PM' },
  { id: 'Night (8:00 – 10:00 PM)', label: 'Night · 8–10 PM' }
];
