/**
 * Supabase SMS Auth Adapter (Production)
 * 
 * Uses official Supabase Phone Auth via SMS provider (e.g. Twilio, MessageBird, Vonage).
 * Zero mock test numbers, zero hardcoded OTP codes.
 */

import { AuthAdapter } from './adapter.js';
import { getSupabase } from '../db.js';
import { config } from '../config.js';

export class SupabaseAuthAdapter extends AuthAdapter {
  constructor() {
    super();
  }

  _getClient() {
    const sb = getSupabase();
    if (!sb) {
      throw new Error('Supabase client is not configured.');
    }
    return sb;
  }

  /** True when codes come from the onscreen-otp function instead of SMS */
  _onscreen() {
    return config.otpMode === 'onscreen';
  }

  async _callOnscreen(payload) {
    const res = await fetch(`${config.supabaseUrl}/functions/v1/onscreen-otp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: config.supabaseAnonKey,
        Authorization: `Bearer ${config.supabaseAnonKey}`
      },
      body: JSON.stringify(payload)
    });
    let data = {};
    try { data = await res.json(); } catch (e) {}
    if (!res.ok || data.error) {
      throw new Error(data.error || `Sign-in service error (${res.status}). Please try again.`);
    }
    return data;
  }

  /** The last code issued on screen for the number being verified (or null) */
  getIssuedCode() {
    return this._issuedCode || null;
  }

  async sendCode(phone) {
    if (this._onscreen()) {
      const data = await this._callOnscreen({ action: 'send', phone });
      this._issuedCode = data.code;
      return { success: true, isTest: false, code: data.code };
    }

    const sb = this._getClient();
    const { error } = await sb.auth.signInWithOtp({
      phone,
      options: {
        channel: 'sms'
      }
    });

    if (error) {
      console.error('[SupabaseAuthAdapter] signInWithOtp error:', error);
      throw error;
    }

    return { success: true, isTest: false };
  }

  async verifyCode(phone, code) {
    const sb = this._getClient();
    if (this._onscreen()) {
      const tokens = await this._callOnscreen({ action: 'verify', phone, code });
      const { data, error } = await sb.auth.setSession({
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token
      });
      if (error) throw error;
      this._issuedCode = null;
      return { success: true, user: data.user, session: data.session };
    }

    const { data, error } = await sb.auth.verifyOtp({
      phone,
      token: code,
      type: 'sms'
    });

    if (error) {
      console.error('[SupabaseAuthAdapter] verifyOtp error:', error);
      throw error;
    }

    return {
      success: true,
      user: data.user,
      session: data.session
    };
  }

  async getSession() {
    const sb = getSupabase();
    if (!sb) return null;
    try {
      const { data, error } = await sb.auth.getSession();
      if (error) return null;
      return data?.session || null;
    } catch (e) {
      return null;
    }
  }

  async getCurrentUser() {
    const sb = getSupabase();
    if (!sb) return null;
    try {
      const { data, error } = await sb.auth.getUser();
      if (error) return null;
      return data?.user || null;
    } catch (e) {
      return null;
    }
  }

  async signOut() {
    const sb = getSupabase();
    if (sb) {
      try {
        // 'local': sign out this browser only, keep the player's other devices signed in
        await sb.auth.signOut({ scope: 'local' });
      } catch (e) {
        console.warn('[SupabaseAuthAdapter] signOut error:', e);
      }
    }
  }
}
