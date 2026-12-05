import { config, isBackendConfigured } from '../config.js';
import { getApiClient } from '../db.js';

const isSupported = () =>
  typeof window !== 'undefined' &&
  'Notification' in window &&
  'PushManager' in window &&
  'serviceWorker' in navigator;

async function getPublicKey() {
  const response = await fetch(`${config.apiUrl}/v1/push/public-key`);
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error?.message || `Push setup request failed (${response.status})`);
  return result;
}

async function authenticatedRequest(method, body) {
  const client = getApiClient();
  if (!client) throw new Error('The APEX backend is not configured.');
  const { data, error } = await client.auth.getSession();
  if (error) throw new Error(error.message || 'Could not verify your sign-in session.');
  const token = data?.session?.access_token;
  if (!token) throw new Error('Sign in to manage background notifications.');

  const response = await fetch(`${config.apiUrl}/v1/push/subscriptions`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Client-Info': 'apex-web-push/1'
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error?.message || `Push subscription request failed (${response.status})`);
  return result;
}

function applicationServerKeyToBytes(key) {
  const padded = `${key}${'='.repeat((4 - key.length % 4) % 4)}`;
  const decoded = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
}

function appWorkerUrls() {
  return {
    scope: new URL('./', window.location.href).href,
    script: new URL('./sw.js', window.location.href).href
  };
}

async function getAppRegistration() {
  const { scope, script } = appWorkerUrls();
  const registration = await navigator.serviceWorker.getRegistration(scope);
  return registration?.active?.scriptURL === script ? registration : null;
}

async function registerAppWorker() {
  const { script } = appWorkerUrls();
  const registration = await navigator.serviceWorker.register('./sw.js');
  if (!registration.active) {
    const worker = registration.installing || registration.waiting;
    if (!worker) throw new Error('The app service worker could not be activated.');
    await new Promise((resolve, reject) => {
      const checkState = () => {
        if (worker.state === 'activated') resolve();
        else if (worker.state === 'redundant') reject(new Error('The app service worker failed to activate.'));
      };
      worker.addEventListener('statechange', checkState);
      checkState();
    });
  }
  if (registration.active?.scriptURL !== script) {
    throw new Error('The app service worker is not ready for background notifications.');
  }
  return registration;
}

export async function getWebPushState() {
  const state = {
    visible: isBackendConfigured(),
    supported: isSupported(),
    enabled: false,
    subscribed: false,
    signedIn: false,
    permission: isSupported() ? Notification.permission : 'unsupported'
  };
  if (!state.visible || !state.supported) return state;

  const client = getApiClient();
  if (!client) return state;
  const [setup, registration, session] = await Promise.all([
    getPublicKey(),
    getAppRegistration(),
    client.auth.getSession()
  ]);
  if (session.error) throw new Error(session.error.message || 'Could not verify your sign-in session.');
  state.signedIn = Boolean(session.data?.session?.access_token);
  state.enabled = Boolean(setup.enabled && setup.publicKey);
  if (registration) {
    const subscription = await registration.pushManager.getSubscription();
    state.subscribed = Boolean(subscription);
  }
  return state;
}

export async function enableWebPush(app = 'player') {
  if (!isSupported()) throw new Error('This browser does not support background notifications.');
  if (Notification.permission !== 'granted') {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Notification permission was not granted.');
  }

  const setup = await getPublicKey();
  if (!setup.enabled || !setup.publicKey) throw new Error('Background notifications are not configured on the server yet.');

  const registration = await registerAppWorker();
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKeyToBytes(setup.publicKey)
    });
  }

  const details = subscription.toJSON();
  if (!details.endpoint || !details.keys?.p256dh || !details.keys?.auth) {
    throw new Error('The browser returned an incomplete push subscription.');
  }
  await authenticatedRequest('POST', {
    app,
    endpoint: details.endpoint,
    p256dh: details.keys.p256dh,
    auth: details.keys.auth
  });
}

export async function disableWebPush() {
  if (!isSupported()) return;
  const registration = await getAppRegistration();
  const subscription = registration ? await registration.pushManager.getSubscription() : null;
  if (!subscription) return;
  const endpoint = subscription.endpoint;
  await subscription.unsubscribe();
  try {
    await authenticatedRequest('DELETE', { endpoint });
  } catch (error) {
    throw new Error(`This device stopped receiving alerts, but server cleanup failed: ${error.message}`);
  }
}

export async function clearLocalPushSubscriptions() {
  if (!isSupported()) return;
  const registrations = await navigator.serviceWorker.getRegistrations();
  const client = getApiClient();
  let token = null;
  const failures = [];
  if (client && isBackendConfigured()) {
    try {
      const { data, error } = await client.auth.getSession();
      if (error) failures.push(error.message || 'Could not verify your sign-in session.');
      else token = data?.session?.access_token || null;
    } catch (error) {
      failures.push(error.message || 'Could not verify your sign-in session.');
    }
  }

  for (const registration of registrations) {
    if (!registration.pushManager) continue;
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) continue;
    const endpoint = subscription.endpoint;
    try {
      await subscription.unsubscribe();
    } catch (error) {
      failures.push(error.message || 'Could not unsubscribe this browser.');
    }
    if (!token) continue;
    try {
      const response = await fetch(`${config.apiUrl}/v1/push/subscriptions`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Client-Info': 'apex-web-push/1'
        },
        body: JSON.stringify({ endpoint })
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        failures.push(result?.error?.message || `HTTP ${response.status}`);
      }
    } catch (error) {
      failures.push(error.message || 'Network error');
    }
  }
  if (failures.length) throw new Error(`Local push was stopped, but server cleanup failed: ${failures.join('; ')}`);
}
