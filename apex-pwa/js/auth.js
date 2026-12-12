/**
 * APEX Authentication & Profile Service
 * 
 * - Pluggable Auth Adapter pattern (backend SMS OTP vs Demo OTP vs Custom Provider)
 * - Profile completion calculation & step-by-step saving
 * - Secure session management & RLS adherence
 */

import { config, isBackendConfigured } from './config.js';
import { getApiClient, getSupabase, ensureSessionReady, queryWithRetry, mutateWithTimeout, resetSessionReady, clearMemoryCache, setWriteGuard } from './db.js';
import { getAllSports } from './sports.js';
import { BackendAuthAdapter } from './auth/backend-adapter.js';
import { DemoOtpAuthAdapter, DEMO_TEST_PHONE_NUMBERS } from './auth/demo-adapter.js';
import { clearLocalPushSubscriptions } from './services/web-push.js';

// Pre-configured test phone numbers (active only in Demo mode)
export const TEST_PHONE_NUMBERS = {
  '+919000000001': '123456',
  '+919000000002': '123456',
  '+919000000003': '123456',
  '+919000000004': '123456',
  '+919000000005': '123456',
  '+919000000006': '123456',
  '+919000000007': '123456',
  '+919000000008': '123456',
  '+919000000009': '123456',
  '+919000000010': '123456'
};

let currentAuthAdapter = null;

/**
 * Get active Auth Adapter instance
 */
export function getAuthAdapter() {
  if (currentAuthAdapter) return currentAuthAdapter;

  if (config.demoAuth || !isBackendConfigured()) {
    currentAuthAdapter = new DemoOtpAuthAdapter();
  } else {
    currentAuthAdapter = new BackendAuthAdapter();
  }
  return currentAuthAdapter;
}

/**
 * True when running with the demo OTP adapter (no real SMS, data on this device)
 */
export function isDemoMode() {
  const adapter = getAuthAdapter();
  return typeof adapter.isDemo === 'function' && adapter.isDemo();
}

/**
 * Switch Auth Adapter (allows dropping in any real SMS or email provider)
 */
export function setAuthAdapter(adapter) {
  currentAuthAdapter = adapter;
}

/**
 * Standardize phone number format:
 * Handles 9876543210, +919876543210, 91 98765 43210, 09876543210
 * Maps all formats cleanly to E.164 (+91XXXXXXXXXX)
 */
export function normalizePhoneNumber(rawPhone) {
  if (!rawPhone) return '';
  let str = String(rawPhone).trim();
  // Strip spaces, dashes, parentheses
  let digits = str.replace(/[^\d]/g, '');

  // Handle +91 or 91 country code
  if (digits.startsWith('91') && digits.length === 12) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0') && digits.length === 11) {
    digits = digits.slice(1);
  }

  if (digits.length === 10) {
    return `+91${digits}`;
  }
  return digits ? `+91${digits}` : '';
}

export const MIN_AGE = config.minAge || 18;

// Local active user and profile state cache
let activeUser = null;
let activeProfile = null;
const authListeners = new Set();

/**
 * Notify all registered auth listeners of state change
 */
function notifyAuthChange(user, profile) {
  authListeners.forEach((fn) => {
    try {
      fn({ user, profile });
    } catch (e) {
      console.error('[APEX Auth Listener Error]', e);
    }
  });
}

/* ---------------------------------------------------------------------------
 * One signed-in player per browser (cloud mode)
 *
 * Supabase keeps ONE login per browser, shared by every tab. If a different
 * player signs in (or signs out) in another tab, this tab must not keep acting
 * as the old player: its requests would carry the new player's login under
 * the old player's name, and the database rightly rejects them. So we watch
 * for that and reload this tab as whoever is now signed in.
 * ------------------------------------------------------------------------- */
let identityWatchStarted = false;
let identityChangeHandled = false;

function cloudAuthActive() {
  return Boolean(getSupabase()) && !isDemoMode();
}

function handleIdentityChange(newUserId) {
  if (identityChangeHandled) return;
  identityChangeHandled = true;
  activeUser = null;
  activeProfile = null;
  clearMemoryCache();
  const msg = newUserId
    ? 'A different player signed in on this browser in another tab. Reloading as that player…'
    : 'You were signed out in another tab. Reloading…';
  try {
    window.dispatchEvent(new CustomEvent('apex:identity-changed', { detail: { userId: newUserId, message: msg } }));
  } catch (e) {}
  setTimeout(() => window.location.reload(), 1800);
}

async function checkIdentity(event) {
  if (!activeUser || identityChangeHandled || !cloudAuthActive()) return;
  try {
    const { data } = await getSupabase().auth.getSession();
    const sessionUserId = data?.session?.user?.id || null;
    if (sessionUserId !== activeUser.id) handleIdentityChange(sessionUserId);
  } catch (e) {}
}

export function startIdentityWatch() {
  if (identityWatchStarted || typeof window === 'undefined' || !cloudAuthActive()) return;
  identityWatchStarted = true;
  setWriteGuard(assertSignedInAsCurrentPlayer);
  try {
    getSupabase().auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') {
        // Let this tab's own login/logout finish updating activeUser first
        setTimeout(() => checkIdentity(event), 0);
      }
    });
  } catch (e) {}
  window.addEventListener('storage', (e) => {
    if (e.key && /^sb-.*-auth-token$/.test(e.key)) checkIdentity('STORAGE');
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkIdentity('VISIBLE');
  });
}

/**
 * Call before any write in cloud mode. Throws (and reloads the tab) if this
 * browser is now signed in as somebody else than the player on screen.
 */
export async function assertSignedInAsCurrentPlayer() {
  if (!cloudAuthActive() || !activeUser) return;
  let sessionUserId = null;
  try {
    const { data } = await getSupabase().auth.getSession();
    sessionUserId = data?.session?.user?.id || null;
  } catch (e) {
    return;
  }
  if (sessionUserId !== activeUser.id) {
    handleIdentityChange(sessionUserId);
    throw new Error(
      sessionUserId
        ? 'Another player signed in on this browser in a different tab. This page is reloading as that player.'
        : 'You were signed out in another tab. Please sign in again.'
    );
  }
}

/**
 * Register auth listener
 */
export function onAuthStateChange(callback) {
  authListeners.add(callback);
  return () => authListeners.delete(callback);
}

/**
 * Calculate completion percentage based strictly on database fields
 * 4 steps = 25% each
 */
export function calculateProfileCompletion(profile) {
  if (!profile) return 0;
  let percent = 0;

  // Step 1: NAME (2-40 chars)
  if (profile.full_name && profile.full_name.trim().length >= 2 && profile.full_name.trim().length <= 40) {
    percent += 25;
  }

  // Step 2: AGE (>= 18)
  if (profile.age && Number(profile.age) >= MIN_AGE) {
    percent += 25;
  }

  // Step 3: EXPERIENCE (at least 1 sport selected with level & years)
  if (Array.isArray(profile.sports_experience) && profile.sports_experience.length > 0) {
    percent += 25;
  }

  // Step 4: PHOTO (uploaded URL present)
  if (profile.photo_url && profile.photo_url.trim().length > 0) {
    percent += 25;
  }

  return percent;
}

/**
 * Determine the next incomplete step index (0: Name, 1: Age, 2: Experience, 3: Photo)
 */
export function getNextIncompleteStep(profile) {
  if (!profile || !profile.full_name || profile.full_name.trim().length < 2) return 0;
  if (!profile.age || Number(profile.age) < MIN_AGE) return 1;
  if (!Array.isArray(profile.sports_experience) || profile.sports_experience.length === 0) return 2;
  if (!profile.photo_url || profile.photo_url.trim().length === 0) return 3;
  return 4; // 100% complete
}

/**
 * Seed initial sports ratings from user's self-reported experience
 */
export function seedRatingsFromExperience(experienceList) {
  const ratings = {};
  getAllSports().forEach((s) => {
    ratings[s.id] = s.defaultRating;
  });

  if (!Array.isArray(experienceList)) return ratings;

  experienceList.forEach((exp) => {
    if (!exp.sport) return;
    let base = 1000;
    if (exp.level === 'beginner') base = 900;
    if (exp.level === 'intermediate') base = 1200;
    if (exp.level === 'advanced') base = 1500;

    // Small longevity calibration
    if (exp.years === '3-5') base += 25;
    if (exp.years === '5_plus') base += 50;

    ratings[exp.sport] = base;
  });

  return ratings;
}

/**
 * Get current active user
 */
export async function getCurrentUser(forceRefresh = false) {
  if (activeUser && !forceRefresh) return activeUser;

  const adapter = getAuthAdapter();
  try {
    const user = await adapter.getCurrentUser();
    activeUser = user || null;
    startIdentityWatch();
    return activeUser;
  } catch (e) {
    console.warn('[APEX Auth] Could not retrieve user from adapter:', e);
  }

  activeUser = null;
  return null;
}

/**
 * Get current user's profile from database
 */
export async function getCurrentProfile(forceRefresh = false) {
  if (activeProfile && !forceRefresh) return activeProfile;

  const user = await getCurrentUser();
  if (!user) {
    activeProfile = null;
    return null;
  }

  const sb = getApiClient();
  if (sb) {
    try {
      const { data } = await queryWithRetry({
        table: 'profiles',
        queryName: `getProfile_${user.id}`,
        cacheKey: `profile:${user.id}`,
        ttlMs: forceRefresh ? 0 : 25000,
        queryFn: (client) =>
          client
            .from('profiles')
            .select('id, phone, full_name, age, photo_url, sports_experience, sports_ratings, completion_percentage, created_at, updated_at')
            .eq('id', user.id)
            .maybeSingle()
      });

      if (data && data.id) {
        activeProfile = {
          ...data,
          completion_percentage: calculateProfileCompletion(data)
        };
        return activeProfile;
      }
    } catch (err) {
      console.warn('[APEX Auth] Error fetching profile:', err);
    }
  }

  // Test mode fallback profile stored in localStorage
  const localProf = localStorage.getItem(`apex_profile_${user.id}`);
  if (localProf) {
    try {
      const parsed = JSON.parse(localProf);
      activeProfile = {
        ...parsed,
        completion_percentage: calculateProfileCompletion(parsed)
      };
      return activeProfile;
    } catch (e) {}
  }

  // Default initial empty profile
  activeProfile = {
    id: user.id,
    phone: user.phone || '',
    full_name: '',
    age: null,
    photo_url: '',
    sports_experience: [],
    sports_ratings: seedRatingsFromExperience([]),
    completion_percentage: 0
  };
  return activeProfile;
}

/**
 * Send OTP via Phone Number (delegates to AuthAdapter)
 */
export async function sendOtp(phone) {
  const formattedPhone = normalizePhoneNumber(phone);
  if (!formattedPhone || formattedPhone.length !== 13) {
    throw new Error('Please enter a valid 10-digit mobile number.');
  }

  const adapter = getAuthAdapter();
  const res = await adapter.sendCode(formattedPhone);

  sessionStorage.setItem('apex_pending_otp_phone', formattedPhone);
  sessionStorage.setItem('apex_pending_otp_time', String(Date.now()));
  return res;
}

/**
 * Verify OTP entered by user (delegates to AuthAdapter)
 */
export async function verifyOtp(phone, token) {
  const formattedPhone = normalizePhoneNumber(phone);
  const cleanToken = token.trim();

  const adapter = getAuthAdapter();
  const res = await adapter.verifyCode(formattedPhone, cleanToken);

  activeUser = res.user;
  const profile = await getCurrentProfile(true);
  notifyAuthChange(activeUser, profile);
  return { success: true, user: res.user, profile };
}

/**
 * Save profile step updates to the backend (and local backup)
 */
export async function saveProfileStep(updates) {
  const user = await getCurrentUser();
  if (!user) throw new Error('User must be logged in to update profile.');

  // Validate Full Name if provided
  if (updates.full_name !== undefined) {
    const trimmed = String(updates.full_name).trim();
    if (trimmed.length < 2 || trimmed.length > 40) {
      throw new Error('Name must be between 2 and 40 characters.');
    }
    updates.full_name = trimmed;
  }

  // Validate Age if provided (MIN_AGE = 18, max 120) - R28
  if (updates.age !== undefined && updates.age !== null) {
    const ageNum = Number(updates.age);
    if (!Number.isInteger(ageNum) || ageNum < MIN_AGE || ageNum > 120) {
      throw new Error(`You must be at least ${MIN_AGE} years of age to join APEX.`);
    }
    updates.age = ageNum;
  }

  // R29: Disallow direct rating tampering or match record overrides
  if (updates.sports_ratings && !updates.sports_experience) {
    delete updates.sports_ratings;
  }
  delete updates.rating;
  delete updates.wins;
  delete updates.losses;
  delete updates.matches_played;

  const current = (await getCurrentProfile()) || {};
  const merged = {
    ...current,
    ...updates,
    id: user.id,
    phone: user.phone || current.phone || ''
  };

  // Seed ratings for newly added sports while preserving existing/earned Elo
  if (updates.sports_experience) {
    const seeded = seedRatingsFromExperience(updates.sports_experience);
    const prevExpList = Array.isArray(current.sports_experience) ? current.sports_experience : [];
    const prevRatings = current.sports_ratings || {};
    const prevSeeded = seedRatingsFromExperience(prevExpList);
    for (const entry of updates.sports_experience) {
      const sp = entry?.sport;
      if (!sp) continue;
      const prevEntry = prevExpList.find((e) => e.sport === sp);
      const existingRating = Number(prevRatings[sp]);
      const unchanged = prevEntry && prevEntry.level === entry.level && prevEntry.years === entry.years;
      const hasEarnedDelta = Number.isFinite(existingRating) && existingRating !== Number(prevSeeded[sp]);
      if (Number.isFinite(existingRating) && (unchanged || hasEarnedDelta)) {
        seeded[sp] = existingRating;
      }
    }
    merged.sports_ratings = seeded;
  }

  merged.completion_percentage = calculateProfileCompletion(merged);

  const sb = getApiClient();
  if (sb) {
    try {
      const { error } = await mutateWithTimeout({
        table: 'profiles',
        mutationName: `saveProfileStep_${user.id}`,
        cacheKeyToInvalidate: `profile:${user.id}`,
        mutateFn: (client) =>
          client.from('profiles').upsert({
            id: user.id,
            phone: merged.phone,
            full_name: merged.full_name,
            age: merged.age,
            photo_url: merged.photo_url,
            sports_experience: merged.sports_experience,
            sports_ratings: merged.sports_ratings,
            completion_percentage: merged.completion_percentage,
            updated_at: new Date().toISOString()
          })
      });

      if (error) {
        console.warn('[APEX Auth] Remote profile upsert error, persisting locally:', error);
      }
    } catch (err) {
      console.warn('[APEX Auth] Database connection error during profile save:', err);
    }
  }

  // Persist locally as cache
  clearMemoryCache('profile:');
  localStorage.setItem(`apex_profile_${user.id}`, JSON.stringify(merged));
  activeProfile = merged;
  notifyAuthChange(user, merged);
  return merged;
}

/**
 * Read any player's locally cached public profile (name, photo, ratings).
 * Used to show opponent details and to apply Elo to both players in demo mode.
 */
export function getLocalProfileById(userId) {
  if (!userId) return null;
  // Stored copy is the source of truth: another tab may have updated this
  // player's rating since our in-memory profile was loaded.
  try {
    const raw = localStorage.getItem(`apex_profile_${userId}`);
    if (raw) {
      const stored = JSON.parse(raw);
      if (activeProfile && activeProfile.id === userId) activeProfile = { ...activeProfile, ...stored };
      return stored;
    }
  } catch (e) {}
  return activeProfile && activeProfile.id === userId ? activeProfile : null;
}

/**
 * Internal (trusted) rating update applied after a CONFIRMED match result.
 * Bypasses the saveProfileStep() anti-tamper guard, which intentionally blocks
 * users from editing their own ratings directly.
 *
 * In production the opponent's rating must be written server-side
 * (database RPC / trigger) because RLS only lets users update their own row.
 */
export async function applyConfirmedRating(userId, sport, newRating) {
  if (!userId || !sport || !Number.isFinite(Number(newRating))) return null;

  const existing = getLocalProfileById(userId) || { id: userId };
  const updated = {
    ...existing,
    sports_ratings: { ...(existing.sports_ratings || seedRatingsFromExperience([])), [sport]: Number(newRating) },
    updated_at: new Date().toISOString()
  };
  updated.completion_percentage = calculateProfileCompletion(updated);

  try {
    localStorage.setItem(`apex_profile_${userId}`, JSON.stringify(updated));
  } catch (e) {}

  const me = await getCurrentUser();
  if (me && me.id === userId) {
    activeProfile = updated;
    const sb = getApiClient();
    if (sb) {
      try {
        await mutateWithTimeout({
          table: 'profiles',
          mutationName: `applyConfirmedRating_${userId}`,
          mutateFn: (client) =>
            client.from('profiles').update({ sports_ratings: updated.sports_ratings, updated_at: new Date().toISOString() }).eq('id', userId)
        });
      } catch (e) {
        console.warn('[APEX Auth] Remote rating update warning:', e);
      }
    }
    notifyAuthChange(me, updated);
  }
  return updated;
}

/**
 * Upload profile photo blob to the backend storage bucket "avatars"
 */
export async function uploadAvatarBlob(blob, onProgress) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be logged in to upload an avatar.');

  if (blob.size > 1024 * 1024) {
    throw new Error('Image size exceeds 1 MB limit.');
  }

  const fileName = `${user.id}/avatar_${Date.now()}.jpg`;
  const sb = getApiClient();

  if (sb) {
    try {
      if (typeof onProgress === 'function') onProgress(30);

      const { data, error } = await sb.storage
        .from('avatars')
        .upload(fileName, blob, {
          contentType: 'image/jpeg',
          upsert: true
        });

      if (error) throw error;
      if (typeof onProgress === 'function') onProgress(80);

      const { data: pubData } = sb.storage.from('avatars').getPublicUrl(fileName);
      const photoUrl = pubData?.publicUrl || '';

      if (typeof onProgress === 'function') onProgress(100);
      return photoUrl;
    } catch (err) {
      console.warn('[APEX Storage] Avatar remote upload warning, falling back to data URL:', err);
    }
  }

  // Test mode fallback: convert blob to Base64 data URL
  if (typeof onProgress === 'function') onProgress(50);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof onProgress === 'function') onProgress(100);
      resolve(reader.result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * Demo mode only: turn this tab into a guest so it can sign in as another
 * player, without signing the current player out of their other tabs.
 */
export async function switchPlayer() {
  const adapter = getAuthAdapter();
  if (typeof adapter.switchAccount !== 'function') return signOut();
  await adapter.switchAccount();
  activeUser = null;
  activeProfile = null;
  clearMemoryCache();
  notifyAuthChange(null, null);
}

/**
 * Sign out
 */
export async function signOut() {
  const adapter = getAuthAdapter();
  try {
    await clearLocalPushSubscriptions();
  } catch (e) {
    console.warn('[APEX Auth] Push subscription cleanup warning:', e.message || e);
  }
  await adapter.signOut();

  activeUser = null;
  activeProfile = null;
  // Clear per-tab data but remember that this tab is now a guest
  const tabGuest = sessionStorage.getItem('apex_tab_guest');
  sessionStorage.clear();
  if (tabGuest) sessionStorage.setItem('apex_tab_guest', tabGuest);
  resetSessionReady();
  clearMemoryCache();
  notifyAuthChange(null, null);
}
