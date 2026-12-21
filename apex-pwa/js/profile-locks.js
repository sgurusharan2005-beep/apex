/**
 * Preferences that stay fixed after first setup (pure logic, no imports).
 * Name, age and chosen sports lock; skill level, years and photo do not.
 * The database enforces the same rule (backend/db/migrations/028_profile_locks.sql).
 */
export function isProfileLocked(profile) {
  return Boolean(profile?.full_name && profile?.age && profile?.sports_experience?.length);
}

/** Why `updates` is not allowed on this profile, or null when it is. */
export function lockViolation(profile, updates) {
  if (!isProfileLocked(profile)) return null;
  if (updates.full_name !== undefined && String(updates.full_name).trim() !== profile.full_name) {
    return 'Your name is locked after setup.';
  }
  if (updates.age !== undefined && Number(updates.age) !== Number(profile.age)) {
    return 'Your age is locked after setup.';
  }
  if (updates.sports_experience) {
    const kept = new Set(updates.sports_experience.map((e) => e.sport));
    if (profile.sports_experience.some((e) => !kept.has(e.sport))) {
      return "You can't remove a sport after setup. You can change your level or add more.";
    }
  }
  return null;
}
