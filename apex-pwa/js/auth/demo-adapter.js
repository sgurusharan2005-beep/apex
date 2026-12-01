/**
 * Demo OTP Auth Adapter (Development, QA & Investor Demo Mode)
 *
 * - Any 10-digit Indian mobile number works; the OTP is always 123456.
 * - Sessions are stored PER BROWSER TAB (sessionStorage) with a localStorage
 *   fallback, so two tabs can be signed in as two different players. This lets
 *   you demo the full two-player flow (post → request → accept → chat → result)
 *   on a single machine.
 * - Excluded from the production bundle by build-production.js.
 */

import { AuthAdapter } from './adapter.js';
import { config } from '../config.js';

export const DEMO_OTP_CODE = '123456';

export const DEMO_TEST_PHONE_NUMBERS = {
  '+919000000001': DEMO_OTP_CODE,
  '+919000000002': DEMO_OTP_CODE,
  '+919000000003': DEMO_OTP_CODE,
  '+919000000004': DEMO_OTP_CODE,
  '+919000000005': DEMO_OTP_CODE,
  '+919000000006': DEMO_OTP_CODE,
  '+919000000007': DEMO_OTP_CODE,
  '+919000000008': DEMO_OTP_CODE,
  '+919000000009': DEMO_OTP_CODE,
  '+919000000010': DEMO_OTP_CODE
};

/** Quick-pick demo accounts shown in the login sheet */
export const DEMO_ACCOUNTS = [
  { phone: '9000000001', label: 'Player 1' },
  { phone: '9000000002', label: 'Player 2' },
  { phone: '9000000009', label: 'Arjun (sample)' },
  { phone: '9000000010', label: 'Priya (sample)' }
];

const LOCAL_SESSION_KEY = 'apex_test_session';
const TAB_SESSION_KEY = 'apex_tab_session';
const TAB_GUEST_KEY = 'apex_tab_guest';
// Device-level list of signed-in user ids. A tab session is only valid while
// its user is in this registry, so clearing site data / signing out that
// account logs out every tab, while two tabs can still be two players.
const REGISTRY_KEY = 'apex_active_sessions';

function readRegistry() {
  const list = readJson(localStorage, REGISTRY_KEY);
  return Array.isArray(list) ? list : [];
}

function writeRegistry(list) {
  try {
    localStorage.setItem(REGISTRY_KEY, JSON.stringify([...new Set(list)]));
  } catch (e) {}
}

function readJson(storage, key) {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export class DemoOtpAuthAdapter extends AuthAdapter {
  constructor(options = {}) {
    super();
    this.otpExpiryMs = options.otpExpiryMs || 300000;
    const prefix = options.storagePrefix || 'apex_';
    this.storagePrefix = prefix;
    this.localSessionKey = prefix === 'apex_' ? LOCAL_SESSION_KEY : `${prefix}test_session`;
    this.tabSessionKey = `${prefix}tab_session`;
    this.tabGuestKey = `${prefix}tab_guest`;
    this.registryKey = `${prefix}active_sessions`;
  }

  _readRegistry() {
    const list = readJson(localStorage, this.registryKey);
    return Array.isArray(list) ? list : [];
  }

  _writeRegistry(list) {
    try {
      localStorage.setItem(this.registryKey, JSON.stringify([...new Set(list)]));
    } catch (e) {}
  }

  isDemo() {
    return true;
  }

  getDemoHint() {
    return `Demo OTP Mode: any 10-digit number works (Demo OTP: ${DEMO_OTP_CODE})`;
  }

  getDemoAccounts() {
    return this.storagePrefix === 'apex_' ? DEMO_ACCOUNTS : [];
  }

  getDemoCode() {
    return DEMO_OTP_CODE;
  }

  async sendCode(phone) {
    const code = DEMO_TEST_PHONE_NUMBERS[phone] || DEMO_OTP_CODE;
    sessionStorage.removeItem(`${this.storagePrefix}used_otp_code`);
    sessionStorage.setItem(`${this.storagePrefix}pending_otp_phone`, phone);
    sessionStorage.setItem(`${this.storagePrefix}pending_otp_code`, code);
    sessionStorage.setItem(`${this.storagePrefix}pending_otp_time`, String(Date.now()));
    return { success: true, isTest: true };
  }

  async verifyCode(phone, code) {
    const cleanToken = String(code).trim();
    const expectedOtp = sessionStorage.getItem(`${this.storagePrefix}pending_otp_code`) || DEMO_TEST_PHONE_NUMBERS[phone] || DEMO_OTP_CODE;

    // Single-use: a code that was already consumed cannot be replayed
    const usedCode = sessionStorage.getItem(`${this.storagePrefix}used_otp_code`);
    if (usedCode === cleanToken) {
      throw new Error('This verification code has already been used. Please request a new code.');
    }

    const sentTime = Number(sessionStorage.getItem(`${this.storagePrefix}pending_otp_time`) || 0);
    const expiryMs = config.otpExpiryMs || this.otpExpiryMs || 300000;
    if (sentTime > 0 && Date.now() - sentTime > expiryMs) {
      throw new Error('This verification code has expired. Please request a new code.');
    }

    if (cleanToken !== expectedOtp && cleanToken !== DEMO_OTP_CODE) {
      throw new Error('Invalid verification code. Please check and try again.');
    }

    sessionStorage.setItem(`${this.storagePrefix}used_otp_code`, cleanToken);
    sessionStorage.removeItem(`${this.storagePrefix}pending_otp_code`);

    const user = {
      id: `test-user-${phone.replace(/\D/g, '')}`,
      phone,
      aud: 'authenticated',
      role: 'authenticated'
    };

    const serialized = JSON.stringify(user);
    sessionStorage.removeItem(this.tabGuestKey);
    sessionStorage.setItem(this.tabSessionKey, serialized);
    localStorage.setItem(this.localSessionKey, serialized);
    this._writeRegistry([...this._readRegistry(), user.id]);
    return { success: true, user };
  }

  async getSession() {
    const user = await this.getCurrentUser();
    if (!user) return null;
    return { user, access_token: 'demo-token', expires_at: Date.now() + 3600000 };
  }

  async getCurrentUser() {
    // 1. A tab where someone logged in keeps that player/partner, as long as still active
    const tabUser = readJson(sessionStorage, this.tabSessionKey);
    if (tabUser && tabUser.id) {
      if (this._readRegistry().includes(tabUser.id)) return tabUser;
      sessionStorage.removeItem(this.tabSessionKey);
    }

    // 2. A tab that chose "Switch player" / signed out stays a guest
    if (sessionStorage.getItem(this.tabGuestKey) === '1') return null;

    // 3. Otherwise follow the device's current session (persisted login).
    const localUser = readJson(localStorage, this.localSessionKey);
    if (localUser && localUser.id) return localUser;
    return null;
  }

  /**
   * Demo helper: make THIS tab a guest without signing the account out of
   * other tabs, so the tab can sign in as a different user.
   */
  async switchAccount() {
    sessionStorage.removeItem(this.tabSessionKey);
    sessionStorage.setItem(this.tabGuestKey, '1');
  }

  async signOut() {
    const me = readJson(sessionStorage, this.tabSessionKey) || readJson(localStorage, this.localSessionKey);
    if (me && me.id) this._writeRegistry(this._readRegistry().filter((id) => id !== me.id));
    const local = readJson(localStorage, this.localSessionKey);
    if (!me || !local || local.id === me.id) localStorage.removeItem(this.localSessionKey);
    sessionStorage.removeItem(this.tabSessionKey);
    sessionStorage.setItem(this.tabGuestKey, '1');
    sessionStorage.removeItem(`${this.storagePrefix}pending_otp_code`);
    sessionStorage.removeItem(`${this.storagePrefix}pending_otp_phone`);
    sessionStorage.removeItem(`${this.storagePrefix}pending_otp_time`);
    sessionStorage.removeItem(`${this.storagePrefix}used_otp_code`);
  }
}
