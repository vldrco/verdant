import { getPlaceById } from '../data/lisbon.js';
import { computeRouteOptions } from '../services/routing.js';

const SAVED_PLACES_KEY = 'verdant_saved_places_v1';
const RECENT_PLACES_KEY = 'verdant_recent_places_v1';

function readJsonStorage(key, fallback) {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore restricted storage environments
  }
}

const initialSavedPlaces = readJsonStorage(SAVED_PLACES_KEY, { home: null, work: null });
const initialRecentPlaces = readJsonStorage(RECENT_PLACES_KEY, []);

const initialCustomPlaces = {};
if (initialSavedPlaces?.home?.id) initialCustomPlaces[initialSavedPlaces.home.id] = initialSavedPlaces.home;
if (initialSavedPlaces?.work?.id) initialCustomPlaces[initialSavedPlaces.work.id] = initialSavedPlaces.work;
if (Array.isArray(initialRecentPlaces)) {
  for (const p of initialRecentPlaces) {
    if (p?.id && p.isCustom) initialCustomPlaces[p.id] = p;
  }
}

/**
 * Client-side application store synchronized with backend persistence.
 */
export const store = {
  serverState: null,

  // Active routing & navigation state
  currentScreen: 'map',
  previousScreen: 'map',
  showTransitLayer: true,
  originId: 'alameda',
  destinationId: 'praca-comercio',
  customPlaces: initialCustomPlaces, // Dynamic places: GPS origin, dropped pins, geocoded streets, Home/Work
  savedPlaces: {
    home: initialSavedPlaces?.home || null,
    work: initialSavedPlaces?.work || null
  },
  recentPlaces: Array.isArray(initialRecentPlaces) ? initialRecentPlaces.slice(0, 6) : [],
  droppedPinPreview: null, // { id, name, area, lat, lng, isResolving }
  selectedModeId: 'walk',
  computedPlan: computeRouteOptions('alameda', 'praca-comercio'),

  // Active trip live tracking state (hydrated from backend activeTrip)
  gpsWatchId: null,
  liveClockTimerId: null,
  liveGpsStatus: 'idle', // 'idle' | 'tracking' | 'unavailable'
  liveRemainingKm: null,

  // Last completed trip summary
  lastCompletedTrip: null,

  // UI search, transit check-in, and sheet selection state
  activeSearchField: 'destination', // 'origin' | 'destination' | 'save-home' | 'save-work'
  originSearchQuery: '',
  destinationSearchQuery: '',
  geocodeResults: [],
  checkInOriginId: 'station-metro-AM',
  checkInDestId: 'station-metro-BC',
  selectedRewardId: 'rail-credit-5',
  selectedTripId: null,
  selectedVoucherId: null,
  selectedChallengeId: null,
  friendLookupQuery: '',
  friendLookupResult: null,
  friendLookupLoading: false,
  profileStatsScope: 'week', // 'week' | 'lifetime'
  historyModeFilter: 'all',
  pendingVerification: null,
  storagePersisted: null,

  registerCustomPlace(place) {
    if (!place || !place.id) return;
    this.customPlaces[place.id] = place;
  },

  setSavedPlace(slot, place) {
    if (slot !== 'home' && slot !== 'work') return;
    if (place) {
      this.registerCustomPlace(place);
      this.savedPlaces[slot] = place;
    } else {
      this.savedPlaces[slot] = null;
    }
    writeJsonStorage(SAVED_PLACES_KEY, this.savedPlaces);
  },

  recordRecentPlace(place) {
    if (!place || !place.id || place.id === 'current-gps') return;
    this.registerCustomPlace(place);
    const filtered = this.recentPlaces.filter((p) => p.id !== place.id);
    this.recentPlaces = [place, ...filtered].slice(0, 6);
    writeJsonStorage(RECENT_PLACES_KEY, this.recentPlaces);
  },

  recomputeRoutes() {
    const origin = getPlaceById(this.originId, this.customPlaces);
    const destination = getPlaceById(this.destinationId, this.customPlaces);
    this.computedPlan = computeRouteOptions(origin, destination);
  }
};
