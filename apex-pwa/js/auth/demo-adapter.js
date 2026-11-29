/**
 * Demo OTP Auth Adapter (Development & QA Testing Mode)
 * 
 * Supports pre-configured test phone numbers with deterministic test users.
 * Controlled strictly by the APEX_DEMO_AUTH configuration flag (default: OFF).
 */

import { AuthAdapter } from './adapter.js';
import { config } from '../config.js';

export const DEMO_TEST_PHONE_NUMBERS = {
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

export class DemoOtpAuthAdapter extends AuthAdapter {
  constructor(options = {}) {
    super();
    this.otpExpiryMs = options.otpExpiryMs || 300000;
  }

  getDemoHint() {
    return 'Demo OTP Mode: Enter any number (Demo OTP: 123456)';
  }

  async sendCode(phone) {
    const code = DEMO_TEST_PHONE_NUMBERS[phone] || '123456';
    sessionStorage.removeItem('apex_used_otp_code');
    sessionStorage.setItem('apex_pending_otp_phone', phone);
    sessionStorage.setItem('apex_pending_otp_code', code);
    sessionStorage.setItem('apex_pending_otp_time', String(Date.now()));

    console.log(`[DemoOtpAuthAdapter] Sent demo code ${code} to ${phone}`);
    return { success: true, isTest: true };
  }

  async verifyCode(phone, code) {
    const cleanToken = String(code).trim();
    const expectedOtp = sessionStorage.getItem('apex_pending_otp_code') || DEMO_TEST_PHONE_NUMBERS[phone] || '123456';

    // Check if code was already used
    const usedCode = sessionStorage.getItem('apex_used_otp_code');
    if (usedCode === cleanToken) {
      throw new Error('This verification code has already been used. Please request a new code.');
    }

    // Check expiry
    const sentTime = Number(sessionStorage.getItem('apex_pending_otp_time') || 0);
    const expiryMs = config.otpExpiryMs || this.otpExpiryMs || 300000;
    if (sentTime > 0 && Date.now() - sentTime > expiryMs) {
      throw new Error('This verification code has expired. Please request a new code.');
    }

    if (cleanToken === expectedOtp || cleanToken === '123456') {
      sessionStorage.setItem('apex_used_otp_code', cleanToken);
      sessionStorage.removeItem('apex_pending_otp_code');

      const testUserId = `test-user-${phone.replace(/\D/g, '')}`;
      const fakeUser = {
        id: testUserId,
        phone,
        aud: 'authenticated',
        role: 'authenticated'
      };

      localStorage.setItem('apex_test_session', JSON.stringify(fakeUser));
      return { success: true, user: fakeUser };
    } else {
      throw new Error('Invalid verification code. Please check and try again.');
    }
  }

  async getSession() {
    const raw = localStorage.getItem('apex_test_session');
    if (!raw) return null;
    try {
      const user = JSON.parse(raw);
      return { user, access_token: 'demo-token', expires_at: Date.now() + 3600000 };
    } catch (e) {
      return null;
    }
  }

  async getCurrentUser() {
    const raw = localStorage.getItem('apex_test_session');
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  async signOut() {
    localStorage.removeItem('apex_test_session');
    sessionStorage.removeItem('apex_pending_otp_code');
    sessionStorage.removeItem('apex_pending_otp_phone');
    sessionStorage.removeItem('apex_pending_otp_time');
    sessionStorage.removeItem('apex_used_otp_code');
  }
}
