import { getApiBaseUrl } from '../config.js';

const DEVICE_TOKEN_STORAGE_KEY = 'verdant_device_token';

function readStoredDeviceToken() {
  try {
    return typeof localStorage !== 'undefined'
      ? localStorage.getItem(DEVICE_TOKEN_STORAGE_KEY)
      : null;
  } catch {
    return null;
  }
}

function saveStoredDeviceToken(token) {
  try {
    if (typeof localStorage !== 'undefined' && token) {
      localStorage.setItem(DEVICE_TOKEN_STORAGE_KEY, token);
    }
  } catch {
    // Ignore restricted storage environments
  }
}

/**
 * HTTP API client communicating with either the local Bun server or the Appwrite Function backend.
 */
async function requestJson(path, options = {}) {
  const baseUrl = getApiBaseUrl();
  const isCrossOrigin = Boolean(baseUrl);
  const fullUrl = isCrossOrigin ? `${baseUrl}${path}` : path;

  const headers = {
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers || {})
  };

  const storedToken = readStoredDeviceToken();
  if (storedToken) {
    headers['X-Verdant-Device-Token'] = storedToken;
  }

  const response = await fetch(fullUrl, {
    credentials: isCrossOrigin ? 'omit' : 'same-origin',
    ...options,
    headers
  });

  const nextToken = response.headers.get('x-verdant-device-token');
  if (nextToken) {
    saveStoredDeviceToken(nextToken);
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(`Unexpected response from API (${response.status})`);
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Request failed (${response.status})`);
  }
  return payload;
}

export const api = {
  getState: () => requestJson('/api/state'),

  geocode: (query) => {
    const params = new URLSearchParams({ q: String(query) });
    return requestJson(`/api/geocode?${params.toString()}`);
  },

  reverseGeocode: (lat, lng) => {
    const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
    return requestJson(`/api/reverse-geocode?${params.toString()}`);
  },

  getRouteGeometry: (origin, destination, mode) => {
    const params = new URLSearchParams({
      fromLat: String(origin.lat),
      fromLng: String(origin.lng),
      toLat: String(destination.lat),
      toLng: String(destination.lng),
      mode: String(mode)
    });
    return requestJson(`/api/route-geometry?${params.toString()}`);
  },

  startActiveTrip: (tripPayload) =>
    requestJson('/api/active-trip', {
      method: 'POST',
      body: JSON.stringify(tripPayload)
    }),

  updateActiveTrip: (patch) =>
    requestJson('/api/active-trip', {
      method: 'PATCH',
      body: JSON.stringify(patch)
    }),

  cancelActiveTrip: () =>
    requestJson('/api/active-trip', {
      method: 'DELETE'
    }),

  completeTrip: (tripPayload) =>
    requestJson('/api/trips', {
      method: 'POST',
      body: JSON.stringify(tripPayload)
    }),

  submitTripFeedback: (tripId, feedback) =>
    requestJson(`/api/trips/${tripId}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ feedback })
    }),

  redeemReward: (rewardId = 'rail-credit-5') =>
    requestJson('/api/rewards/redeem', {
      method: 'POST',
      body: JSON.stringify({ rewardId })
    }),

  markVoucherUsed: (voucherId) =>
    requestJson(`/api/rewards/vouchers/${voucherId}/use`, {
      method: 'POST'
    }),

  toggleChallenge: (challengeId, joined) =>
    requestJson(`/api/challenges/${challengeId}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ joined })
    }),

  checkHandleAvailability: (handle) => {
    const params = new URLSearchParams({ handle: String(handle || '') });
    return requestJson(`/api/handles/check?${params.toString()}`);
  },

  lookupUserByHandle: (handle) => {
    const params = new URLSearchParams({ handle: String(handle || '') });
    return requestJson(`/api/users/lookup?${params.toString()}`);
  },

  sendFriendRequest: (handle) =>
    requestJson('/api/friends/request', {
      method: 'POST',
      body: JSON.stringify({ handle })
    }),

  acceptFriendRequest: (requestId) =>
    requestJson(`/api/friends/requests/${requestId}/accept`, {
      method: 'POST'
    }),

  declineFriendRequest: (requestId) =>
    requestJson(`/api/friends/requests/${requestId}/decline`, {
      method: 'POST'
    }),

  removeFriend: (friendshipId) =>
    requestJson(`/api/friends/${friendshipId}`, {
      method: 'DELETE'
    }),

  updateProfile: (profilePatch) =>
    requestJson('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(profilePatch)
    }),

  requestEmailLink: (email) =>
    requestJson('/api/auth/request-link', {
      method: 'POST',
      body: JSON.stringify({ email })
    }),

  verifyEmailAuth: (payload) =>
    requestJson('/api/auth/verify', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  discardOrSignOut: () =>
    requestJson('/api/auth/discard', {
      method: 'POST'
    })
};
