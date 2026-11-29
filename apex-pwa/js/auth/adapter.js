/**
 * APEX Auth Adapter Interface
 * 
 * Abstract contract for authentication providers (e.g. Supabase SMS, Twilio, Firebase, Demo).
 * Any provider must implement these 5 core methods.
 */

export class AuthAdapter {
  /**
   * Optional helper hint for demo / test mode UI (returns null in production)
   * @returns {string|null}
   */
  getDemoHint() {
    return null;
  }

  /** True only for the demo/QA adapter */
  isDemo() {
    return false;
  }

  /** Quick-pick demo accounts (demo adapter only) */
  getDemoAccounts() {
    return [];
  }

  /**
   * Send verification code to the identifier (e.g. E.164 phone number)
   * @param {string} identifier
   * @returns {Promise<{ success: boolean, isTest?: boolean, message?: string }>}
   */
  async sendCode(identifier) {
    throw new Error('sendCode must be implemented by AuthAdapter');
  }

  /**
   * Verify the code entered by the user
   * @param {string} identifier
   * @param {string} code
   * @returns {Promise<{ success: boolean, user: object, session?: object }>}
   */
  async verifyCode(identifier, code) {
    throw new Error('verifyCode must be implemented by AuthAdapter');
  }

  /**
   * Get current authenticated session if valid
   * @returns {Promise<object|null>}
   */
  async getSession() {
    throw new Error('getSession must be implemented by AuthAdapter');
  }

  /**
   * Get current authenticated user
   * @returns {Promise<object|null>}
   */
  async getCurrentUser() {
    throw new Error('getCurrentUser must be implemented by AuthAdapter');
  }

  /**
   * Terminate active session
   * @returns {Promise<void>}
   */
  async signOut() {
    throw new Error('signOut must be implemented by AuthAdapter');
  }
}
