/**
 * APEX Login Sheet Component
 * 
 * - Bottom sheet sliding up from bottom with blur backdrop-filter
 * - Step 1: Phone number (+91 default) & "Send OTP"
 * - Step 2: 6 separate OTP boxes with autofocus, auto-advance, auto-submit, 30s resend timer
 * - Pluggable Auth Adapter integration (SMS vs Demo OTP)
 * - Post-login routing to Profile Setup (if incomplete) or direct action resumption
 */

import { config } from '../config.js';
import { icons } from '../icons.js';
import { esc, partnerPortalUrl } from '../components.js';
import { sendOtp, verifyOtp, getCurrentProfile, calculateProfileCompletion, normalizePhoneNumber, getAuthAdapter, TEST_PHONE_NUMBERS } from '../auth.js';
import { showProfileSetup } from './profile-setup.js';

let pendingAction = null;
let currentPhone = '';
let resendTimerInterval = null;
let resendCountdown = 30;
let isSendingOtp = false;
let activeSheetOptions = {};

function defaultAuthHandlers() {
  return {
    sendOtp,
    verifyOtp,
    getAuthAdapter,
    normalizePhoneNumber,
    testPhoneNumbers: TEST_PHONE_NUMBERS
  };
}

function onKeyDownEscape(e) {
  if (e.key === 'Escape') {
    hideLoginSheet();
  }
}

// history.back() fires popstate asynchronously. Count the back-navigations we
// trigger ourselves so a late popstate can't close a freshly re-opened sheet.
let selfTriggeredPops = 0;
let hideCleanupTimer = null;
let popListenerAttached = false;

function onPopStateDismiss() {
  if (selfTriggeredPops > 0) {
    selfTriggeredPops--;
    return;
  }
  const $container = document.getElementById('login-sheet-container');
  if ($container && $container.querySelector('.bottom-sheet.visible')) {
    hideLoginSheet(false);
  }
}

/**
 * Open the login sheet
 */
export function showLoginSheet({
  onComplete = null,
  pendingActionDesc = 'continue',
  title = 'Sign in to APEX',
  eyebrow = 'ACCOUNT ACCESS',
  authHandlers = null,
  skipPlayerProfileCheck = false
} = {}) {
  // Cancel a pending close-animation cleanup so it can't wipe this new sheet
  clearTimeout(hideCleanupTimer);
  pendingAction = onComplete;
  activeSheetOptions = {
    title,
    eyebrow,
    authHandlers: authHandlers || defaultAuthHandlers(),
    skipPlayerProfileCheck
  };
  let $container = document.getElementById('login-sheet-container');
  if (!$container) {
    $container = document.createElement('div');
    $container.id = 'login-sheet-container';
    document.body.appendChild($container);
  }

  // Push modal state for Android/browser back button dismiss (Y1)
  try {
    history.pushState({ apexSheet: 'login' }, '');
    if (!popListenerAttached) {
      window.addEventListener('popstate', onPopStateDismiss);
      popListenerAttached = true;
    }
  } catch (e) {}

  document.addEventListener('keydown', onKeyDownEscape);
  renderStep1($container, pendingActionDesc);

  // Trigger smooth slide up
  requestAnimationFrame(() => {
    $container.querySelector('.bottom-sheet-backdrop')?.classList.add('visible');
    $container.querySelector('.bottom-sheet')?.classList.add('visible');
  });
}

/**
 * Dismiss the login sheet
 */
export function hideLoginSheet(navigateBack = true) {
  document.removeEventListener('keydown', onKeyDownEscape);
  clearInterval(resendTimerInterval);

  if (navigateBack && history.state?.apexSheet === 'login') {
    try {
      selfTriggeredPops++;
      history.back();
    } catch (e) {
      selfTriggeredPops = Math.max(0, selfTriggeredPops - 1);
    }
  }
  const $container = document.getElementById('login-sheet-container');
  if (!$container) return;

  const backdrop = $container.querySelector('.bottom-sheet-backdrop');
  const sheet = $container.querySelector('.bottom-sheet');

  if (backdrop && sheet) {
    backdrop.classList.remove('visible');
    sheet.classList.remove('visible');
    clearTimeout(hideCleanupTimer);
    hideCleanupTimer = setTimeout(() => {
      $container.innerHTML = '';
    }, 300);
  } else {
    $container.innerHTML = '';
  }
}

/**
 * Render Step 1: Phone number
 */
function renderStep1(container, pendingActionDesc = 'continue') {
  clearInterval(resendTimerInterval);
  isSendingOtp = false;
  const authApi = activeSheetOptions.authHandlers || defaultAuthHandlers();
  const adapter = authApi.getAuthAdapter();
  const title = activeSheetOptions.title || 'Sign in to APEX';
  const eyebrow = activeSheetOptions.eyebrow || 'ACCOUNT ACCESS';

  container.innerHTML = `
    <div class="bottom-sheet-backdrop visible" id="sheet-backdrop" aria-hidden="true"></div>
    <div class="bottom-sheet visible" role="dialog" aria-modal="true" aria-labelledby="login-sheet-title">
      <div class="bottom-sheet-handle"></div>
      
      <div class="sheet-header">
        <div>
          <span class="label-upper">${esc(eyebrow)}</span>
          <h2 id="login-sheet-title" style="font-size: 1.35rem; margin-top: 2px;">${esc(title)}</h2>
          <p class="text-muted" style="font-size: 0.85rem; margin-top: 4px;">
            Sign in with your phone to ${esc(pendingActionDesc)}.
          </p>
        </div>
        <button class="sheet-close-btn" id="btn-close-sheet" aria-label="Close login sheet">
          ${icons.close}
        </button>
      </div>

      ${adapter.getDemoHint() ? `
      <!-- Quick Test Mode Helper Pill -->
      <div style="margin: 12px 0 16px;">
        <button id="btn-quick-test" class="quick-test-pill" type="button">
          <span class="check-circle" style="width: 16px; height: 16px;">${icons.check}</span>
          <span>${esc(adapter.getDemoHint())}</span>
        </button>
        ${(adapter.getDemoAccounts?.() || []).length ? `
          <div class="demo-accounts" aria-label="Demo accounts">
            <span class="label-upper" style="font-size: 0.62rem;">Quick demo accounts</span>
            <div class="demo-account-chips">
              ${adapter.getDemoAccounts().map((a) => `
                <button type="button" class="place-chip demo-account-chip" data-phone="${esc(a.phone)}">${esc(a.label)}</button>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
      ` : ''}

      <form id="phone-form" class="sheet-form" novalidate>
        <div class="input-group">
          <label for="phone-input" class="label-upper">Phone Number</label>
          <div class="phone-input-wrap">
            <span class="phone-prefix">+91</span>
            <input
              type="tel"
              id="phone-input"
              name="phone"
              class="phone-input"
              placeholder="90000 00001"
              maxlength="16"
              inputmode="numeric"
              autocomplete="tel-national"
              required
            />
          </div>
          <span class="inline-error" id="phone-error"></span>
        </div>

        <button type="submit" id="btn-send-otp" class="btn-pill btn-block" style="margin-top: 18px;">
          <span>Send OTP</span>
          ${icons.chevronRight}
        </button>
      </form>

      <p class="partner-signin-line">
        Own a venue? <a href="${partnerPortalUrl()}">Sign in as a venue partner</a>
      </p>
    </div>
  `;

  // Attach backdrop click to dismiss
  container.querySelector('#sheet-backdrop')?.addEventListener('click', hideLoginSheet);
  container.querySelector('#btn-close-sheet')?.addEventListener('click', hideLoginSheet);

  // Quick test button (active only when demoAuth is enabled)
  const phoneInput = container.querySelector('#phone-input');
  if (adapter.getDemoHint()) {
    container.querySelector('#btn-quick-test')?.addEventListener('click', () => {
      const nums = authApi.testPhoneNumbers || TEST_PHONE_NUMBERS || {};
      const demoNum = Object.keys(nums)[0];
      if (!demoNum) return;
      phoneInput.value = demoNum.replace(/^\+91/, '');
      phoneInput.focus();
    });
    container.querySelectorAll('.demo-account-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        phoneInput.value = chip.getAttribute('data-phone');
        container.querySelector('#phone-form')?.requestSubmit();
      });
    });
  }

  // Submit phone form
  const form = container.querySelector('#phone-form');
  const errorEl = container.querySelector('#phone-error');
  const sendBtn = container.querySelector('#btn-send-otp');

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isSendingOtp) return; // Prevent spamming / rapid repeated clicks (D7)
    errorEl.textContent = '';
    const rawVal = phoneInput.value.trim();
    const formatted = (authApi.normalizePhoneNumber || normalizePhoneNumber)(rawVal);

    if (!formatted || formatted.length !== 13) {
      errorEl.textContent = 'Please enter a valid 10-digit mobile number.';
      phoneInput.focus();
      return;
    }

    isSendingOtp = true;
    currentPhone = formatted;
    sendBtn.disabled = true;
    sendBtn.innerHTML = `<span>Sending...</span>`;

    try {
      await authApi.sendOtp(currentPhone);
      isSendingOtp = false;
      renderStep2(container);
    } catch (err) {
      isSendingOtp = false;
      // Provider errors (e.g. Twilio account misconfigured) are not useful to
      // players and leak internals, so show a plain message instead.
      const raw = String(err?.message || '');
      console.error('[APEX Login] sendOtp failed:', raw);
      errorEl.textContent = /provider|twilio|sms/i.test(raw)
        ? "We couldn't send the SMS code right now. Please try again in a little while."
        : /rate|too many|seconds/i.test(raw)
          ? 'Too many attempts. Please wait a minute and try again.'
          : raw || 'Failed to send OTP. Please check the number and try again.';
      sendBtn.disabled = false;
      sendBtn.innerHTML = `<span>Send OTP</span> ${icons.chevronRight}`;
    }
  });

  setTimeout(() => phoneInput?.focus(), 250);
}

/**
 * Render Step 2: 6-box OTP entry
 */
function renderStep2(container) {
  const authApi = activeSheetOptions.authHandlers || defaultAuthHandlers();
  const adapter = authApi.getAuthAdapter();

  container.innerHTML = `
    <div class="bottom-sheet-backdrop visible" id="sheet-backdrop" aria-hidden="true"></div>
    <div class="bottom-sheet visible" role="dialog" aria-modal="true" aria-labelledby="otp-sheet-title">
      <div class="bottom-sheet-handle"></div>

      <div class="sheet-header">
        <div>
          <span class="label-upper">VERIFICATION</span>
          <h2 id="otp-sheet-title" style="font-size: 1.35rem; margin-top: 2px;">Enter 6-digit Code</h2>
          <p class="text-muted" style="font-size: 0.85rem; margin-top: 4px;">
            ${adapter.getIssuedCode?.() ? 'Code for' : 'Sent to'} <strong>${esc(currentPhone)}</strong>${adapter.getDemoHint() ? ` · (${esc(adapter.getDemoHint())})` : ''} · 
            <button id="btn-change-number" class="link-btn" type="button">Change</button>
          </p>
        </div>
        <button class="sheet-close-btn" id="btn-close-sheet" aria-label="Close login sheet">
          ${icons.close}
        </button>
      </div>

      ${adapter.getIssuedCode?.() ? `
      <button type="button" class="issued-code-pill" id="btn-fill-issued-code" aria-label="Fill in your sign-in code">
        <span class="issued-code-label">YOUR CODE</span>
        <strong class="issued-code-value" id="issued-code-value">${esc(adapter.getIssuedCode())}</strong>
        <span class="issued-code-hint">Tap to fill</span>
      </button>
      ` : ''}

      <!-- 6 OTP Boxes with Autofocus -->
      <div class="otp-container" style="margin: 24px 0 16px;">
        <div class="otp-inputs" id="otp-inputs-row">
          <input type="text" class="otp-box" maxlength="1" inputmode="numeric" pattern="[0-9]*" autocomplete="one-time-code" data-index="0" autofocus />
          <input type="text" class="otp-box" maxlength="1" inputmode="numeric" pattern="[0-9]*" data-index="1" />
          <input type="text" class="otp-box" maxlength="1" inputmode="numeric" pattern="[0-9]*" data-index="2" />
          <input type="text" class="otp-box" maxlength="1" inputmode="numeric" pattern="[0-9]*" data-index="3" />
          <input type="text" class="otp-box" maxlength="1" inputmode="numeric" pattern="[0-9]*" data-index="4" />
          <input type="text" class="otp-box" maxlength="1" inputmode="numeric" pattern="[0-9]*" data-index="5" />
        </div>
        <div class="inline-error text-center" id="otp-error" style="margin-top: 10px;"></div>
      </div>

      <!-- 30s Resend Countdown -->
      <div class="text-center" style="margin-bottom: 20px;">
        <span id="resend-timer-text" class="text-muted" style="font-size: 0.85rem;">
          Resend code in <strong id="resend-seconds">30</strong>s
        </span>
        <button id="btn-resend-otp" class="link-btn" style="display: none; font-size: 0.88rem;" type="button">
          Resend OTP
        </button>
      </div>

      <button id="btn-verify-otp" class="btn-pill btn-block" type="button">
        <span>Verify & Proceed</span>
        ${icons.check}
      </button>
    </div>
  `;

  // Attach backdrop click to dismiss
  container.querySelector('#sheet-backdrop')?.addEventListener('click', hideLoginSheet);
  container.querySelector('#btn-close-sheet')?.addEventListener('click', hideLoginSheet);
  container.querySelector('#btn-change-number')?.addEventListener('click', () => {
    currentPhone = '';
    renderStep1(container);
  });

  const boxes = Array.from(container.querySelectorAll('.otp-box'));
  const errorEl = container.querySelector('#otp-error');
  const verifyBtn = container.querySelector('#btn-verify-otp');
  const timerText = container.querySelector('#resend-timer-text');
  const secondsEl = container.querySelector('#resend-seconds');
  const resendBtn = container.querySelector('#btn-resend-otp');

  // Start 30s countdown
  resendCountdown = 30;
  clearInterval(resendTimerInterval);
  resendTimerInterval = setInterval(() => {
    resendCountdown--;
    if (secondsEl) secondsEl.textContent = String(resendCountdown);
    if (resendCountdown <= 0) {
      clearInterval(resendTimerInterval);
      if (timerText) timerText.style.display = 'none';
      if (resendBtn) resendBtn.style.display = 'inline-block';
    }
  }, 1000);

  // Resend handler
  resendBtn?.addEventListener('click', async () => {
    try {
      resendBtn.style.display = 'none';
      timerText.style.display = 'inline-block';
      resendCountdown = 30;
      secondsEl.textContent = '30';
      errorEl.textContent = '';
      await authApi.sendOtp(currentPhone);
      const fresh = adapter.getIssuedCode?.();
      const codeEl = container.querySelector('#issued-code-value');
      if (fresh && codeEl) codeEl.textContent = fresh;
      boxes[0]?.focus();
    } catch (err) {
      errorEl.textContent = 'Failed to resend code. Please try again.';
      resendBtn.style.display = 'inline-block';
      timerText.style.display = 'none';
    }
  });

  // On-screen code: tap the pill to fill all six boxes and verify
  container.querySelector('#btn-fill-issued-code')?.addEventListener('click', () => {
    const code = String(adapter.getIssuedCode?.() || '');
    if (code.length !== 6) return;
    boxes.forEach((b, i) => { b.value = code[i]; });
    triggerVerification();
  });

  // Collect full token
  function getEnteredCode() {
    return boxes.map((b) => b.value).join('');
  }

  // Auto-verify when 6 digits are complete
  async function triggerVerification() {
    const code = getEnteredCode();
    if (code.length !== 6) {
      errorEl.textContent = 'Please enter all 6 digits of the verification code.';
      return;
    }

    errorEl.textContent = '';
    verifyBtn.disabled = true;
    verifyBtn.innerHTML = `<span>Verifying...</span>`;

    try {
      const res = await authApi.verifyOtp(currentPhone, code);
      clearInterval(resendTimerInterval);
      hideLoginSheet();

      if (activeSheetOptions.skipPlayerProfileCheck) {
        if (typeof pendingAction === 'function') {
          pendingAction(res);
        }
        return;
      }

      // Check profile completion status
      const profile = await getCurrentProfile(true);
      const completion = calculateProfileCompletion(profile);

      if (completion < 100) {
        // Mandatory profile setup for new or incomplete users
        showProfileSetup({
          onComplete: () => {
            if (typeof pendingAction === 'function') {
              pendingAction();
            }
          }
        });
      } else {
        // Returning user with complete profile: resume exact action
        if (typeof pendingAction === 'function') {
          pendingAction();
        }
      }
    } catch (err) {
      errorEl.textContent = err.message || 'Incorrect or expired code. Please try again.';
      verifyBtn.disabled = false;
      verifyBtn.innerHTML = `<span>Verify & Proceed</span> ${icons.check}`;
      boxes.forEach((b) => (b.value = ''));
      boxes[0]?.focus();
    }
  }

  // Box navigation & auto-advance
  boxes.forEach((box, idx) => {
    box.addEventListener('input', (e) => {
      const val = e.target.value.replace(/\D/g, '');
      box.value = val ? val[val.length - 1] : '';

      if (box.value && idx < 5) {
        boxes[idx + 1].focus();
      }

      if (getEnteredCode().length === 6) {
        triggerVerification();
      }
    });

    box.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !box.value && idx > 0) {
        boxes[idx - 1].focus();
        boxes[idx - 1].value = '';
      }
    });

    box.addEventListener('paste', (e) => {
      e.preventDefault();
      const pasted = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '');
      if (!pasted) return;
      const digits = pasted.slice(0, 6).split('');
      digits.forEach((d, i) => {
        if (boxes[i]) boxes[i].value = d;
      });
      const nextIdx = Math.min(digits.length, 5);
      boxes[nextIdx]?.focus();

      if (getEnteredCode().length === 6) {
        triggerVerification();
      }
    });
  });

  verifyBtn?.addEventListener('click', triggerVerification);
  setTimeout(() => boxes[0]?.focus(), 250);
}
