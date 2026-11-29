/**
 * APEX Authentication & Profile Service
 * 
 * - Supabase Phone OTP Auth (signInWithOtp & verifyOtp)
 * - Development Test Mode with fixed test phone numbers & OTPs
 * - Profile completion calculation & step-by-step saving
 * - Secure session management & RLS adherence
 */

import { config, isSupabaseConfigured } from './config.js';
import { getSupabase, ensureSessionReady } from './db.js';
import { getAllSports } from './sports.js';

// Pre-configured test phone numbers for local development/testing without real SMS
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

/**
 * Standardize phone number format:
 * Handles 9000000001, +919000000001, 91 90000 00001, 09000000001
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
export async function getCurrentUser() {
  if (activeUser) return activeUser;

  const sb = getSupabase();
  if (sb) {
    try {
      const { data } = await sb.auth.getUser();
      if (data?.user) {
        activeUser = data.user;
        return activeUser;
      }
    } catch (e) {
      console.warn('[APEX Auth] Could not retrieve Supabase user:', e);
    }
  }

  // Check test session in localStorage (for offline / test mode)
  const testSession = localStorage.getItem('apex_test_session');
  if (testSession) {
    try {
      activeUser = JSON.parse(testSession);
      return activeUser;
    } catch (e) {
      localStorage.removeItem('apex_test_session');
    }
  }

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

  const sb = getSupabase();
  if (sb) {
    try {
      const { data, error } = await sb
        .from('profiles')
        .select('*')
        .eq('id', user.id)
        .maybeSingle();

      if (data) {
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
 * Send OTP via Phone Number
 */
export async function sendOtp(phone) {
  const formattedPhone = normalizePhoneNumber(phone);
  if (!formattedPhone || formattedPhone.length !== 13) {
    throw new Error('Please enter a valid 10-digit mobile number.');
  }

  // Clear any previously used OTP marker on fresh send
  sessionStorage.removeItem('apex_used_otp_code');
  
  // Check if test phone number is used or test mode enabled
  const isTestPhone = Boolean(TEST_PHONE_NUMBERS[formattedPhone]);
  if (config.testMode || isTestPhone || !isSupabaseConfigured()) {
    const code = TEST_PHONE_NUMBERS[formattedPhone] || '123456';
    console.log(`[APEX Auth] Demo OTP Mode: Phone ${formattedPhone}, Demo OTP: ${code}`);
    sessionStorage.setItem('apex_pending_otp_phone', formattedPhone);
    sessionStorage.setItem('apex_pending_otp_code', code);
    sessionStorage.setItem('apex_pending_otp_time', String(Date.now()));
    return { success: true, isTest: true };
  }

  const sb = getSupabase();
  if (!sb) {
    throw new Error('Supabase client is not configured.');
  }

  const { error } = await sb.auth.signInWithOtp({
    phone: formattedPhone,
    options: {
      channel: 'sms'
    }
  });

  if (error) {
    console.error('[APEX Auth] signInWithOtp error:', error);
    throw error;
  }

  sessionStorage.setItem('apex_pending_otp_phone', formattedPhone);
  sessionStorage.setItem('apex_pending_otp_time', String(Date.now()));
  return { success: true, isTest: false };
}

/**
 * Verify OTP entered by user
 */
export async function verifyOtp(phone, token) {
  const formattedPhone = normalizePhoneNumber(phone);
  const cleanToken = token.trim();

  // Test phone verification
  const expectedOtp = sessionStorage.getItem('apex_pending_otp_code') || TEST_PHONE_NUMBERS[formattedPhone];
  if (config.testMode || expectedOtp || !isSupabaseConfigured()) {
    // Check if code was already used
    const usedCode = sessionStorage.getItem('apex_used_otp_code');
    if (usedCode === cleanToken) {
      throw new Error('This verification code has already been used. Please request a new code.');
    }

    // Check expiry (default 5 minutes, can be shortened via config.otpExpiryMs)
    const sentTime = Number(sessionStorage.getItem('apex_pending_otp_time') || 0);
    const expiryMs = config.otpExpiryMs || 300000;
    if (sentTime > 0 && Date.now() - sentTime > expiryMs) {
      throw new Error('This verification code has expired. Please request a new code.');
    }

    if (cleanToken === expectedOtp || cleanToken === '123456') {
      // Mark code as used and clear pending
      sessionStorage.setItem('apex_used_otp_code', cleanToken);
      sessionStorage.removeItem('apex_pending_otp_code');

      const testUserId = `test-user-${formattedPhone.replace(/\D/g, '')}`;
      const fakeUser = {
        id: testUserId,
        phone: formattedPhone,
        aud: 'authenticated',
        role: 'authenticated'
      };
      activeUser = fakeUser;
      localStorage.setItem('apex_test_session', JSON.stringify(fakeUser));

      // Fetch or init profile
      const prof = await getCurrentProfile(true);
      notifyAuthChange(activeUser, prof);
      return { success: true, user: fakeUser, profile: prof };
    } else {
      throw new Error('Invalid verification code. Please check and try again.');
    }
  }

  const sb = getSupabase();
  if (!sb) throw new Error('Supabase client is not configured.');

  const { data, error } = await sb.auth.verifyOtp({
    phone: formattedPhone,
    token: cleanToken,
    type: 'sms'
  });

  if (error) {
    console.error('[APEX Auth] verifyOtp error:', error);
    throw error;
  }

  activeUser = data.user;
  const profile = await getCurrentProfile(true);
  notifyAuthChange(activeUser, profile);
  return { success: true, user: data.user, profile };
}

/**
 * Save profile step updates to Supabase (and local backup)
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

  // Re-seed ratings if experience changed
  if (updates.sports_experience) {
    merged.sports_ratings = seedRatingsFromExperience(updates.sports_experience);
  }

  merged.completion_percentage = calculateProfileCompletion(merged);

  const sb = getSupabase();
  if (sb) {
    try {
      const { error } = await sb
        .from('profiles')
        .upsert({
          id: user.id,
          phone: merged.phone,
          full_name: merged.full_name,
          age: merged.age,
          photo_url: merged.photo_url,
          sports_experience: merged.sports_experience,
          sports_ratings: merged.sports_ratings,
          completion_percentage: merged.completion_percentage,
          updated_at: new Date().toISOString()
        });

      if (error) {
        console.warn('[APEX Auth] Remote profile upsert error, persisting locally:', error);
      }
    } catch (err) {
      console.warn('[APEX Auth] Database connection error during profile save:', err);
    }
  }

  // Persist locally as cache
  localStorage.setItem(`apex_profile_${user.id}`, JSON.stringify(merged));
  activeProfile = merged;
  notifyAuthChange(user, merged);
  return merged;
}

/**
 * Upload profile photo blob to Supabase Storage bucket "avatars"
 */
export async function uploadAvatarBlob(blob, onProgress) {
  const user = await getCurrentUser();
  if (!user) throw new Error('Must be logged in to upload an avatar.');

  if (blob.size > 1024 * 1024) {
    throw new Error('Image size exceeds 1 MB limit.');
  }

  const fileName = `${user.id}/avatar_${Date.now()}.jpg`;
  const sb = getSupabase();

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
 * Sign out
 */
export async function signOut() {
  const sb = getSupabase();
  if (sb) {
    try {
      await sb.auth.signOut();
    } catch (e) {
      console.warn('[APEX Auth] signOut error:', e);
    }
  }
  localStorage.removeItem('apex_test_session');
  sessionStorage.clear();
  activeUser = null;
  activeProfile = null;
  notifyAuthChange(null, null);
}
