/**
 * Supabase SMS Auth Adapter (Production)
 * 
 * Uses official Supabase Phone Auth via SMS provider (e.g. Twilio, MessageBird, Vonage).
 * Zero mock test numbers, zero hardcoded OTP codes.
 */

import { AuthAdapter } from './adapter.js';
import { getSupabase } from '../db.js';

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

  async sendCode(phone) {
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
        await sb.auth.signOut();
      } catch (e) {
        console.warn('[SupabaseAuthAdapter] signOut error:', e);
      }
    }
  }
}
