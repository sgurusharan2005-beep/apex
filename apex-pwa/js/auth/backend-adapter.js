/**
 * Backend SMS Auth Adapter (Production)
 *
 * Phone + one-time code through the APEX backend (/v1/auth/otp, /v1/auth/verify).
 * Which SMS provider delivers the code (Twilio, MSG91, AWS SNS...) is a
 * backend setting. Zero mock test numbers, zero hardcoded OTP codes.
 */

import { AuthAdapter } from './adapter.js';
import { getApiClient } from '../db.js';

export class BackendAuthAdapter extends AuthAdapter {
  constructor() {
    super();
  }

  _getClient() {
    const client = getApiClient();
    if (!client) {
      throw new Error('APEX backend is not configured.');
    }
    return client;
  }

  async sendCode(phone) {
    this._issuedCode = null;
    const { data, error } = await this._getClient().auth.signInWithOtp({ phone });
    if (error) {
      console.error('[BackendAuthAdapter] signInWithOtp error:', error);
      throw error;
    }
    // On-screen mode (backend SMS_PROVIDER=onscreen): the login sheet shows this code
    this._issuedCode = data?.code || null;
    return { success: true, isTest: false, code: this._issuedCode };
  }

  /** The code issued on screen for the number being verified, or null when it went by SMS */
  getIssuedCode() {
    return this._issuedCode || null;
  }

  async verifyCode(phone, code) {
    const { data, error } = await this._getClient().auth.verifyOtp({ phone, token: code, type: 'sms' });
    if (error) {
      console.error('[BackendAuthAdapter] verifyOtp error:', error);
      throw error;
    }
    return {
      success: true,
      user: data.user,
      session: data.session
    };
  }

  async getSession() {
    const client = getApiClient();
    if (!client) return null;
    try {
      const { data, error } = await client.auth.getSession();
      if (error) return null;
      return data?.session || null;
    } catch (e) {
      return null;
    }
  }

  async getCurrentUser() {
    const client = getApiClient();
    if (!client) return null;
    try {
      const { data, error } = await client.auth.getUser();
      if (error) return null;
      return data?.user || null;
    } catch (e) {
      return null;
    }
  }

  async signOut() {
    const client = getApiClient();
    if (client) {
      try {
        await client.auth.signOut();
      } catch (e) {
        console.warn('[BackendAuthAdapter] signOut error:', e);
      }
    }
  }
}
