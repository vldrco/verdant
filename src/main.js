import { renderBottomNavigation, renderTopBar } from './components/chrome.js';
import { destroyActiveMap } from './components/mapWidget.js';
import { closeSheet, openSheet, renderSheetContent } from './components/sheets.js';
import { showToast } from './components/toast.js';
import { endAppTour, isTourActive, nextTourStep, prevTourStep, startAppTour } from './components/tour.js';
import { buildCustomPlace, getAllTransitStationPlaces, getPlaceById } from './data/lisbon.js';
import { api } from './services/api.js';
import { buildTransitCheckInTrip } from './services/routing.js';
import { store } from './state/store.js';
import { renderActiveTripView, stopLiveTripTrackers } from './views/activeTripView.js';
import { renderCompareView } from './views/compareView.js';
import { renderImpactGuideView } from './views/impactGuideView.js';
import { renderMapView } from './views/mapView.js';
import { renderProfileView } from './views/profileView.js';
import { renderRewardsView } from './views/rewardsView.js';
import { renderRouteView } from './views/routeView.js';
import { renderTogetherView } from './views/togetherView.js';
import { renderTripCompleteView } from './views/tripCompleteView.js';

const topBarEl = document.getElementById('top-bar');
const appViewEl = document.getElementById('app-view');
const bottomNavEl = document.getElementById('bottom-navigation');
const sheetRootEl = document.getElementById('sheet-root');
const tourRootEl = document.getElementById('tour-root');
const shellEl = document.getElementById('mobile-viewport-shell');

function renderCurrentView() {
  if (store.currentScreen === 'active-trip' && !store.serverState?.activeTrip) {
    store.currentScreen = 'map';
  }
  if (store.currentScreen === 'trip-complete' && !store.lastCompletedTrip) {
    store.currentScreen = 'map';
  }

  if (store.currentScreen !== 'active-trip') {
    stopLiveTripTrackers();
  }

  destroyActiveMap();

  const knownScreens = [
    'map',
    'compare',
    'route',
    'active-trip',
    'trip-complete',
    'rewards',
    'together',
    'profile',
    'impact-guide'
  ];
  if (!knownScreens.includes(store.currentScreen)) {
    store.currentScreen = 'map';
  }

  renderTopBar(topBarEl, store.currentScreen);

  switch (store.currentScreen) {
    case 'compare':
      renderCompareView(appViewEl);
      break;
    case 'route':
      renderRouteView(appViewEl);
      break;
    case 'active-trip':
      renderActiveTripView(appViewEl);
      break;
    case 'trip-complete':
      renderTripCompleteView(appViewEl);
      break;
    case 'rewards':
      renderRewardsView(appViewEl);
      break;
    case 'together':
      renderTogetherView(appViewEl);
      break;
    case 'profile':
      renderProfileView(appViewEl);
      break;
    case 'impact-guide':
      renderImpactGuideView(appViewEl);
      break;
    case 'map':
    default:
      store.currentScreen = 'map';
      renderMapView(appViewEl, {
        onSelectDestination: (placeId) => {
          if (placeId === store.originId) return;
          store.destinationId = placeId;
          store.recomputeRoutes();
          openSheet(sheetRootEl, 'destination-search');
        },
        onOpenCheckIn: () => {
          openSheet(sheetRootEl, 'station-checkin');
        },
        onLocationUpdated: () => {
          renderCurrentView();
        },
        onDropPin: (lat, lng) => {
          const pin = buildCustomPlace({
            id: 'dropped-pin',
            name: 'Dropped pin',
            lat,
            lng
          });
          store.registerCustomPlace(pin);
          store.droppedPinPreview = { ...pin, isResolving: true };
          renderCurrentView();

          api
            .reverseGeocode(lat, lng)
            .then((rev) => {
              if (!store.droppedPinPreview || store.droppedPinPreview.lat !== lat) return;
              const resolved = rev?.place
                ? buildCustomPlace({
                    id: 'dropped-pin',
                    name: rev.place.name,
                    area: rev.place.area,
                    lat,
                    lng
                  })
                : pin;
              store.registerCustomPlace(resolved);
              store.droppedPinPreview = { ...resolved, isResolving: false };
              const titleEl = document.getElementById('map-pin-preview-title');
              const metaEl = document.getElementById('map-pin-preview-meta');
              const markerLabelEl = document.getElementById('map-dropped-pin-label');
              if (titleEl) titleEl.textContent = resolved.name;
              if (metaEl) metaEl.textContent = resolved.area;
              if (markerLabelEl) markerLabelEl.textContent = resolved.name;
            })
            .catch(() => {
              if (!store.droppedPinPreview) return;
              store.droppedPinPreview.isResolving = false;
              const metaEl = document.getElementById('map-pin-preview-meta');
              if (metaEl) metaEl.textContent = pin.area;
            });
        }
      });
      break;
  }

  renderBottomNavigation(bottomNavEl, store.currentScreen);
}

function navigateTo(screenName) {
  if (screenName === 'impact-guide' && store.currentScreen && store.currentScreen !== 'impact-guide') {
    store.previousScreen = store.currentScreen;
  }
  store.currentScreen = screenName;
  if (window.location.hash !== `#${screenName}`) {
    history.replaceState(null, '', `#${screenName}`);
  }
  renderCurrentView();

  // Quietly sync latest multi-user state (skip while spotlight tour is active)
  if (!isTourActive() && (screenName === 'together' || screenName === 'profile')) {
    api
      .getState()
      .then((freshState) => {
        store.serverState = freshState;
        if (
          !isTourActive() &&
          store.currentScreen === screenName &&
          sheetRootEl.classList.contains('is-hidden')
        ) {
          renderCurrentView();
        } else {
          renderTopBar(topBarEl, store.currentScreen);
          renderBottomNavigation(bottomNavEl, store.currentScreen);
        }
      })
      .catch(() => {
        // Keep current cached state silently
      });
  }
}

function launchGuidedTour(returnScreen = 'map') {
  closeSheet(sheetRootEl);
  startAppTour({
    tourRootEl,
    shellEl,
    returnScreen,
    onNavigate: (screenName) => {
      navigateTo(screenName);
    },
    onComplete: ({ completed, targetScreen }) => {
      if (completed && targetScreen !== 'impact-guide') {
        showToast("You're all set. Ready for your first Lisbon trip!", 'success');
      }
    }
  });
}

async function finishActiveTrip() {
  const trip = store.serverState?.activeTrip;
  if (!trip) return;

  stopLiveTripTrackers();

  const { origin, destination, distanceKm, startedVia, mode } = trip;
  const result = await api.completeTrip({
    originId: origin.id,
    originName: origin.name,
    destinationId: destination.id,
    destinationName: destination.name,
    mode: mode.id,
    distanceKm: mode.distanceKm || distanceKm,
    durationMin: mode.durationMin,
    costEur: mode.costEur,
    co2Kg: mode.co2Kg,
    co2SavedKg: mode.co2SavedKg,
    pointsEarned: mode.points,
    startedVia
  });

  store.serverState = result.state;
  const savedTrip = result.state.recentTrips.find((t) => String(t.id) === String(result.tripId)) || {
    id: result.tripId,
    origin_name: origin.name,
    destination_name: destination.name,
    distance_km: mode.distanceKm || distanceKm,
    duration_min: mode.durationMin,
    cost_eur: mode.costEur,
    co2_kg: mode.co2Kg,
    co2_saved_kg: mode.co2SavedKg,
    points_earned: mode.points,
    feedback: null
  };

  store.lastCompletedTrip = {
    tripId: result.tripId,
    tripRecord: savedTrip,
    modeLabel: mode.label
  };

  if (mode.points > 0) {
    showToast(`+${mode.points} points added to your wallet!`, 'success');
  }
  if (Array.isArray(result.completedChallenges)) {
    for (const ch of result.completedChallenges) {
      showToast(`Challenge complete: ${ch.title} (+${ch.bonusPoints} bonus pts)!`, 'success');
    }
  }

  navigateTo('trip-complete');
}

async function handleAction(actionTarget) {
  const action = actionTarget.dataset.action;

  try {
    switch (action) {
      case 'navigate': {
        const target = actionTarget.dataset.target;
        if (target === 'map') {
          store.droppedPinPreview = null;
          if (store.originId !== 'dropped-pin' && store.destinationId !== 'dropped-pin') {
            delete store.customPlaces['dropped-pin'];
          }
        }
        if (target) navigateTo(target);
        break;
      }

      case 'open-sheet': {
        const sheetId = actionTarget.dataset.sheet;
        if (sheetId === 'add-friend') {
          store.friendLookupQuery = '';
          store.friendLookupResult = null;
          store.friendLookupLoading = false;
        }
        if (sheetId === 'destination-search') {
          store.activeSearchField = 'destination';
          store.originSearchQuery = '';
          store.destinationSearchQuery = '';
          store.geocodeResults = [];
        }
        if (sheetId) openSheet(sheetRootEl, sheetId);
        break;
      }

      case 'open-challenge-detail': {
        const challengeId = actionTarget.dataset.challengeId;
        if (challengeId) {
          store.selectedChallengeId = challengeId;
          openSheet(sheetRootEl, 'challenge-detail');
        }
        break;
      }

      case 'close-sheet': {
        closeSheet(sheetRootEl);
        break;
      }

      case 'complete-onboarding':
      case 'skip-onboarding': {
        const nameInput = document.getElementById('welcome-name-input');
        const handleInput = document.getElementById('welcome-handle-input');
        const enteredName = action === 'complete-onboarding' ? (nameInput?.value || '').trim() : '';
        const enteredHandle = action === 'complete-onboarding' ? (handleInput?.value || '').trim() : '';

        const patch = { onboardingCompleted: true };
        if (enteredName) patch.name = enteredName;
        if (enteredHandle) patch.handle = enteredHandle;

        const result = await api.updateProfile(patch);
        store.serverState = result.state;
        closeSheet(sheetRootEl);
        renderCurrentView();
        showToast(
          enteredName
            ? `Welcome, ${enteredName} (${result.state.profile.handle})!`
            : `Welcome to Verdant! Your handle is ${result.state.profile.handle}.`,
          'success'
        );
        launchGuidedTour('map');
        break;
      }

      case 'start-app-tour': {
        launchGuidedTour(store.currentScreen || 'map');
        break;
      }

      case 'tour-next': {
        nextTourStep();
        break;
      }

      case 'tour-prev': {
        prevTourStep();
        break;
      }

      case 'tour-skip': {
        endAppTour({ completed: false });
        break;
      }

      case 'tour-finish': {
        endAppTour({ completed: true });
        break;
      }

      case 'tour-open-guide': {
        store.previousScreen = 'map';
        endAppTour({ completed: true, targetScreen: 'impact-guide' });
        break;
      }

      case 'pick-search-place': {
        const placeId = actionTarget.dataset.placeId;
        if (!placeId) break;
        const chosen = getPlaceById(placeId, store.customPlaces);
        const field = store.activeSearchField || 'destination';

        if (field === 'save-home' || field === 'save-work') {
          const slot = field === 'save-home' ? 'home' : 'work';
          store.setSavedPlace(slot, chosen);
          store.activeSearchField = 'destination';
          store.destinationSearchQuery = '';
          store.geocodeResults = [];
          renderSheetContent(sheetRootEl, 'destination-search');
          showToast(`${slot === 'home' ? 'Home' : 'Work'} saved as ${chosen.name}.`, 'success');
          break;
        }

        if (field === 'origin') {
          if (placeId === store.destinationId) {
            store.destinationId = store.originId;
          }
          store.originId = placeId;
          store.recordRecentPlace(chosen);
          store.originSearchQuery = '';
          store.geocodeResults = [];
          store.activeSearchField = 'destination';
          store.recomputeRoutes();
          renderSheetContent(sheetRootEl, 'destination-search');
          if (store.currentScreen === 'map') renderCurrentView();
          break;
        }

        if (placeId !== store.originId) {
          store.destinationId = placeId;
          store.recordRecentPlace(chosen);
          store.destinationSearchQuery = '';
          store.geocodeResults = [];
          store.recomputeRoutes();
          renderSheetContent(sheetRootEl, 'destination-search');
        }
        break;
      }

      case 'clear-search-field': {
        const field = actionTarget.dataset.field;
        if (field === 'origin') {
          store.originSearchQuery = '';
          store.activeSearchField = 'origin';
        } else {
          store.destinationSearchQuery = '';
          store.activeSearchField = 'destination';
        }
        store.geocodeResults = [];
        renderSheetContent(sheetRootEl, 'destination-search');
        const focusEl = document.getElementById(
          field === 'origin' ? 'origin-search-input' : 'destination-search-input'
        );
        if (focusEl) focusEl.focus();
        break;
      }

      case 'use-live-origin': {
        if (!('geolocation' in navigator)) {
          showToast('Location services are unavailable in this browser.', 'error');
          break;
        }
        showToast('Getting your current location…', 'info');
        navigator.geolocation.getCurrentPosition(
          async (pos) => {
            const { latitude, longitude } = pos.coords;
            let placeName = 'My location';
            let placeArea = 'Live GPS';
            try {
              const rev = await api.reverseGeocode(latitude, longitude);
              if (rev?.place?.name) {
                placeName = rev.place.name;
                placeArea = `My location · ${rev.place.area}`;
              }
            } catch {
              // Keep generic label
            }
            const gpsPlace = buildCustomPlace({
              id: 'current-gps',
              name: placeName,
              area: placeArea,
              lat: latitude,
              lng: longitude
            });
            store.registerCustomPlace(gpsPlace);
            store.originId = 'current-gps';
            store.originSearchQuery = '';
            store.activeSearchField = 'destination';
            store.recomputeRoutes();
            renderSheetContent(sheetRootEl, 'destination-search');
            if (store.currentScreen === 'map') renderCurrentView();
            showToast(`Start set to ${placeName}.`, 'success');
          },
          () => {
            showToast('Location access declined. Type any street or postal code instead.', 'info');
          },
          { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 }
        );
        break;
      }

      case 'pick-saved-place': {
        const slot = actionTarget.dataset.slot;
        const saved = store.savedPlaces?.[slot];
        if (!saved) break;
        store.registerCustomPlace(saved);
        if (store.activeSearchField === 'origin') {
          if (saved.id === store.destinationId) store.destinationId = store.originId;
          store.originId = saved.id;
          store.activeSearchField = 'destination';
          store.recomputeRoutes();
          renderSheetContent(sheetRootEl, 'destination-search');
        } else {
          if (saved.id === store.originId) {
            showToast('Origin and destination are the same place.', 'info');
            break;
          }
          store.destinationId = saved.id;
          store.recordRecentPlace(saved);
          store.recomputeRoutes();
          closeSheet(sheetRootEl);
          navigateTo('compare');
        }
        break;
      }

      case 'edit-saved-place': {
        const slot = actionTarget.dataset.slot;
        if (slot !== 'home' && slot !== 'work') break;
        store.activeSearchField = slot === 'home' ? 'save-home' : 'save-work';
        store.destinationSearchQuery = '';
        store.geocodeResults = [];
        renderSheetContent(sheetRootEl, 'destination-search');
        document.getElementById('destination-search-input')?.focus();
        break;
      }

      case 'cancel-saved-place-edit': {
        store.activeSearchField = 'destination';
        store.destinationSearchQuery = '';
        store.geocodeResults = [];
        renderSheetContent(sheetRootEl, 'destination-search');
        break;
      }

      case 'dismiss-pin-preview': {
        store.droppedPinPreview = null;
        if (store.originId !== 'dropped-pin' && store.destinationId !== 'dropped-pin') {
          delete store.customPlaces['dropped-pin'];
        }
        renderCurrentView();
        break;
      }

      case 'pin-directions-here': {
        if (!store.droppedPinPreview) break;
        const pin = store.droppedPinPreview;
        store.registerCustomPlace(pin);
        store.destinationId = pin.id;
        store.recordRecentPlace(pin);
        store.droppedPinPreview = null;
        store.recomputeRoutes();
        navigateTo('compare');
        break;
      }

      case 'pin-start-here': {
        if (!store.droppedPinPreview) break;
        const pin = store.droppedPinPreview;
        store.registerCustomPlace(pin);
        store.originId = pin.id;
        store.droppedPinPreview = null;
        store.recomputeRoutes();
        showToast(`Start set to ${pin.name}.`, 'success');
        renderCurrentView();
        break;
      }

      case 'swap-origin-dest': {
        const prevOrigin = store.originId;
        store.originId = store.destinationId;
        store.destinationId = prevOrigin;
        store.originSearchQuery = '';
        store.destinationSearchQuery = '';
        store.recomputeRoutes();
        renderSheetContent(sheetRootEl, 'destination-search');
        if (store.currentScreen === 'map') {
          renderCurrentView();
        }
        break;
      }

      case 'swap-compare-route': {
        const prevOrigin = store.originId;
        store.originId = store.destinationId;
        store.destinationId = prevOrigin;
        store.recomputeRoutes();
        renderCurrentView();
        break;
      }

      case 'confirm-destination': {
        // If user typed a street/postal query without clicking a result row, auto-pick the top result
        if (store.destinationSearchQuery.trim().length >= 2) {
          const topOption = sheetRootEl.querySelector('[data-action="pick-search-place"]');
          const topId = topOption?.dataset?.placeId;
          if (topId && topId !== store.originId) {
            const topPlace = getPlaceById(topId, store.customPlaces);
            store.destinationId = topId;
            store.recordRecentPlace(topPlace);
          }
        }
        store.recomputeRoutes();
        closeSheet(sheetRootEl);
        navigateTo('compare');
        break;
      }

      case 'select-mode': {
        const modeId = actionTarget.dataset.mode;
        if (modeId && store.computedPlan.modes[modeId]) {
          store.selectedModeId = modeId;
          navigateTo('route');
        }
        break;
      }

      case 'start-trip': {
        const plan = store.computedPlan;
        const mode = plan.modes[store.selectedModeId] || plan.modes.walk;
        const result = await api.startActiveTrip({
          origin: plan.origin,
          destination: plan.destination,
          distanceKm: mode.distanceKm || plan.distanceKm,
          startedVia: 'app',
          mode
        });
        store.serverState = result.state;
        navigateTo('active-trip');
        break;
      }

      case 'start-station-checkin': {
        const trip = buildTransitCheckInTrip(store.checkInOriginId, store.checkInDestId);
        const result = await api.startActiveTrip(trip);
        store.serverState = result.state;
        closeSheet(sheetRootEl);
        showToast(`Checked in at ${trip.origin.stationName}.`, 'success');
        navigateTo('active-trip');
        break;
      }

      case 'complete-active-trip': {
        actionTarget.disabled = true;
        try {
          await finishActiveTrip();
        } finally {
          actionTarget.disabled = false;
        }
        break;
      }

      case 'confirm-cancel-trip': {
        stopLiveTripTrackers();
        const result = await api.cancelActiveTrip();
        store.serverState = result.state;
        closeSheet(sheetRootEl);
        showToast('Journey cancelled.', 'info');
        navigateTo('map');
        break;
      }

      case 'submit-feedback': {
        const feedback = actionTarget.dataset.feedback;
        const tripId = store.lastCompletedTrip?.tripId;
        if (!tripId || !feedback) break;

        const result = await api.submitTripFeedback(tripId, feedback);
        store.serverState = result.state;
        store.lastCompletedTrip.tripRecord.feedback = feedback;
        renderCurrentView();
        showToast('Feedback saved.', 'success');
        break;
      }

      case 'open-reward-sheet': {
        store.selectedRewardId = actionTarget.dataset.rewardId || 'rail-credit-5';
        openSheet(sheetRootEl, 'reward-redemption');
        break;
      }

      case 'confirm-redemption': {
        const rewardId = actionTarget.dataset.rewardId || store.selectedRewardId || 'rail-credit-5';
        actionTarget.disabled = true;
        try {
          const result = await api.redeemReward(rewardId);
          store.serverState = result.state;
          store.selectedVoucherId = result.redemption.id;
          renderCurrentView();
          openSheet(sheetRootEl, 'voucher-pass');
          showToast('Reward redeemed. Your pass is ready!', 'success');
        } finally {
          actionTarget.disabled = false;
        }
        break;
      }

      case 'open-voucher-pass': {
        store.selectedVoucherId = actionTarget.dataset.voucherId || null;
        openSheet(sheetRootEl, 'voucher-pass');
        break;
      }

      case 'copy-voucher-code': {
        const code = actionTarget.dataset.code;
        if (code && navigator.clipboard) {
          await navigator.clipboard.writeText(code);
          showToast(`Copied ${code}`, 'success');
        } else if (code) {
          showToast(`Code: ${code}`, 'info');
        }
        break;
      }

      case 'mark-voucher-used': {
        const voucherId = (actionTarget.dataset.voucherId || '').trim();
        if (!voucherId) break;
        const result = await api.markVoucherUsed(voucherId);
        store.serverState = result.state;
        closeSheet(sheetRootEl);
        renderCurrentView();
        showToast('Voucher marked as used.', 'info');
        break;
      }

      case 'toggle-challenge': {
        const challengeId = actionTarget.dataset.challengeId;
        const joined = actionTarget.dataset.joined === 'true';
        const refreshSheet = actionTarget.dataset.refreshSheet;
        const result = await api.toggleChallenge(challengeId, joined);
        store.serverState = result.state;
        renderCurrentView();
        if (refreshSheet && !sheetRootEl.classList.contains('is-hidden')) {
          renderSheetContent(sheetRootEl, refreshSheet);
        }
        showToast(joined ? 'Joined weekly challenge!' : 'Left challenge.', 'info');
        break;
      }

      case 'copy-own-handle': {
        const handle = actionTarget.dataset.handle || store.serverState?.profile?.handle || '';
        if (handle && navigator.clipboard) {
          await navigator.clipboard.writeText(handle);
          showToast(`Copied ${handle}. Share it with friends!`, 'success');
        } else if (handle) {
          showToast(`Your handle is ${handle}`, 'info');
        }
        break;
      }

      case 'lookup-friend-handle': {
        const handleEl = document.getElementById('friend-handle-input');
        const cleaned = (handleEl?.value || '').trim().replace(/^@+/, '').toLowerCase();
        store.friendLookupQuery = cleaned;
        if (!cleaned) {
          showToast('Enter a friend’s @handle to search.', 'error');
          return;
        }
        store.friendLookupLoading = true;
        renderSheetContent(sheetRootEl, 'add-friend');
        try {
          store.friendLookupResult = await api.lookupUserByHandle(cleaned);
        } finally {
          store.friendLookupLoading = false;
          renderSheetContent(sheetRootEl, 'add-friend');
        }
        break;
      }

      case 'send-friend-request': {
        const handle = actionTarget.dataset.handle || store.friendLookupQuery;
        if (!handle) {
          showToast('Please enter a handle first.', 'error');
          return;
        }
        actionTarget.disabled = true;
        try {
          const result = await api.sendFriendRequest(handle);
          store.serverState = result.state;
          const cleaned = handle.replace(/^@+/, '').toLowerCase();
          store.friendLookupResult = await api.lookupUserByHandle(cleaned);
          renderCurrentView();
          if (sheetRootEl.dataset.activeSheet === 'add-friend') {
            renderSheetContent(sheetRootEl, 'add-friend');
          }
          showToast(
            result.status === 'accepted'
              ? `You and @${cleaned} are now in each other’s circle!`
              : `Friend request sent to @${cleaned}, awaiting approval.`,
            'success'
          );
        } finally {
          actionTarget.disabled = false;
        }
        break;
      }

      case 'accept-friend-request': {
        const requestId = (actionTarget.dataset.requestId || '').trim();
        if (!requestId) break;
        const result = await api.acceptFriendRequest(requestId);
        store.serverState = result.state;
        renderCurrentView();
        if (sheetRootEl.dataset.activeSheet === 'add-friend' && store.friendLookupQuery) {
          store.friendLookupResult = await api.lookupUserByHandle(store.friendLookupQuery);
          renderSheetContent(sheetRootEl, 'add-friend');
        }
        showToast('Friend request accepted. Added to your circle!', 'success');
        break;
      }

      case 'decline-friend-request': {
        const requestId = (actionTarget.dataset.requestId || '').trim();
        if (!requestId) break;
        const result = await api.declineFriendRequest(requestId);
        store.serverState = result.state;
        renderCurrentView();
        if (sheetRootEl.dataset.activeSheet === 'add-friend' && store.friendLookupQuery) {
          store.friendLookupResult = await api.lookupUserByHandle(store.friendLookupQuery);
          renderSheetContent(sheetRootEl, 'add-friend');
        }
        showToast('Request removed.', 'info');
        break;
      }

      case 'remove-friend': {
        const friendId = (actionTarget.dataset.friendId || '').trim();
        if (!friendId) break;
        const result = await api.removeFriend(friendId);
        store.serverState = result.state;
        renderCurrentView();
        showToast('Removed from your circle.', 'info');
        break;
      }

      case 'set-stats-scope': {
        const scope = actionTarget.dataset.scope;
        if (scope === 'week' || scope === 'lifetime') {
          store.profileStatsScope = scope;
          renderCurrentView();
        }
        break;
      }

      case 'filter-history': {
        const filter = actionTarget.dataset.filter;
        if (filter) {
          store.historyModeFilter = filter;
          renderSheetContent(sheetRootEl, 'full-history');
        }
        break;
      }

      case 'open-trip-detail': {
        const tripId = (actionTarget.dataset.tripId || '').trim();
        if (!tripId) break;
        store.selectedTripId = tripId;
        openSheet(sheetRootEl, 'trip-detail');
        break;
      }

      case 'submit-detail-feedback': {
        const tripId = (actionTarget.dataset.tripId || '').trim();
        const feedback = actionTarget.dataset.feedback;
        if (!tripId || !feedback) break;
        const result = await api.submitTripFeedback(tripId, feedback);
        store.serverState = result.state;
        renderSheetContent(sheetRootEl, 'trip-detail');
        renderCurrentView();
        showToast('Feedback updated.', 'success');
        break;
      }

      case 'replay-trip-route': {
        const originId = actionTarget.dataset.originId;
        const destinationId = actionTarget.dataset.destinationId;
        if (originId && destinationId && originId !== destinationId) {
          store.originId = originId;
          store.destinationId = destinationId;
          store.recomputeRoutes();
          closeSheet(sheetRootEl);
          navigateTo('compare');
        }
        break;
      }

      case 'save-display-name': {
        const nameInput = document.getElementById('profile-name-input');
        const handleInput = document.getElementById('profile-handle-input');
        const name = (nameInput?.value || '').trim();
        const handle = (handleInput?.value || '').trim();
        if (!name) {
          showToast('Please enter a display name.', 'error');
          return;
        }
        const patch = { name };
        if (handle) patch.handle = handle;
        const result = await api.updateProfile(patch);
        store.serverState = result.state;
        closeSheet(sheetRootEl);
        renderCurrentView();
        showToast(`Profile saved (${result.state.profile.handle}).`, 'success');
        break;
      }

      case 'toggle-discoverable': {
        const nextVal = actionTarget.dataset.discoverable === 'true';
        const result = await api.updateProfile({ isDiscoverable: nextVal });
        store.serverState = result.state;
        renderSheetContent(sheetRootEl, 'settings-data');
        showToast(
          nextVal
            ? 'Friends can now find you by your @handle.'
            : 'Your @handle is hidden from friend search.',
          'info'
        );
        break;
      }

      case 'request-email-link': {
        const emailInput = document.getElementById('link-email-input');
        const email = (emailInput?.value || '').trim().toLowerCase();
        if (!email) {
          showToast('Please enter your email address.', 'error');
          return;
        }
        actionTarget.disabled = true;
        try {
          const result = await api.requestEmailLink(email);
          store.pendingVerification = result;
          renderSheetContent(sheetRootEl, 'link-email');
          showToast(
            result.delivery === 'email'
              ? `Verification email sent to ${result.email}.`
              : `Verification code ready for ${result.email}.`,
            'info'
          );
        } finally {
          actionTarget.disabled = false;
        }
        break;
      }

      case 'reset-email-step': {
        store.pendingVerification = null;
        renderSheetContent(sheetRootEl, 'link-email');
        break;
      }

      case 'verify-email-code': {
        const codeInput = document.getElementById('verify-code-input');
        const code = (codeInput?.value || '').replace(/\s+/g, '');
        const email = store.pendingVerification?.email || '';
        if (!email || code.length !== 6) {
          showToast('Enter the 6-digit verification code.', 'error');
          return;
        }
        actionTarget.disabled = true;
        try {
          const result = await api.verifyEmailAuth({ email, code });
          store.serverState = result.state;
          store.pendingVerification = null;
          closeSheet(sheetRootEl);
          renderCurrentView();

          if (result.action === 'merged') {
            const tripsText =
              result.mergedTripsCount > 0
                ? ` (${result.mergedTripsCount} guest ${result.mergedTripsCount === 1 ? 'trip' : 'trips'} merged)`
                : '';
            showToast(`Synced with your existing account${tripsText}!`, 'success');
          } else if (result.action === 'switched') {
            showToast(`Switched this device to ${result.state.profile.email}.`, 'success');
          } else {
            showToast('Email linked. Your progress is now synced online!', 'success');
          }
        } finally {
          actionTarget.disabled = false;
        }
        break;
      }

      case 'discard-account': {
        stopLiveTripTrackers();
        actionTarget.disabled = true;
        try {
          const result = await api.discardOrSignOut();
          store.serverState = result.state;
          store.pendingVerification = null;
          store.customPlaces = {};
          store.originId = 'alameda';
          store.destinationId = 'praca-comercio';
          store.selectedModeId = 'walk';
          store.recomputeRoutes();
          closeSheet(sheetRootEl);
          navigateTo('map');
          showToast(
            result.discardedKind === 'signed_out'
              ? 'Signed out of this device. New guest session ready.'
              : 'Guest account discarded. Fresh device session started with 50 pts.',
            'info'
          );
        } finally {
          actionTarget.disabled = false;
        }
        break;
      }

      default:
        break;
    }
  } catch (error) {
    showToast(error instanceof Error ? error.message : 'Something went wrong.', 'error');
  }
}

// Delegated event listeners
shellEl.addEventListener('click', (event) => {
  const actionTarget = event.target.closest('[data-action]');
  if (!actionTarget) return;
  void handleAction(actionTarget);
});

shellEl.addEventListener('change', (event) => {
  const target = event.target;
  if (target.matches('[data-action="change-origin"]')) {
    const nextOrigin = target.value;
    if (nextOrigin === store.destinationId) {
      store.destinationId = store.originId;
    }
    store.originId = nextOrigin;
    store.recomputeRoutes();
    renderSheetContent(sheetRootEl, 'destination-search');
    if (store.currentScreen === 'map') {
      renderCurrentView();
    }
  } else if (target.matches('[data-action="change-checkin-origin"]')) {
    store.checkInOriginId = target.value;
    if (store.checkInDestId === store.checkInOriginId) {
      const alt = getAllTransitStationPlaces().find((p) => p.id !== store.checkInOriginId);
      store.checkInDestId = alt ? alt.id : 'station-metro-BC';
    }
    renderSheetContent(sheetRootEl, 'station-checkin');
  } else if (target.matches('[data-action="change-checkin-dest"]')) {
    store.checkInDestId = target.value;
    renderSheetContent(sheetRootEl, 'station-checkin');
  }
});

sheetRootEl.addEventListener('click', (event) => {
  if (event.target === sheetRootEl && sheetRootEl.dataset.activeSheet !== 'welcome') {
    closeSheet(sheetRootEl);
  }
});

document.addEventListener('keydown', (event) => {
  if (isTourActive()) {
    if (event.key === 'Escape') {
      endAppTour({ completed: false });
    } else if (event.key === 'ArrowRight') {
      nextTourStep();
    } else if (event.key === 'ArrowLeft') {
      prevTourStep();
    }
    return;
  }

  if (
    event.key === 'Escape' &&
    !sheetRootEl.classList.contains('is-hidden') &&
    sheetRootEl.dataset.activeSheet !== 'welcome'
  ) {
    closeSheet(sheetRootEl);
  }
});

async function requestPersistentBrowserStorage() {
  try {
    if (!navigator.storage) return;
    if (typeof navigator.storage.persist === 'function') {
      const granted = await navigator.storage.persist();
      store.storagePersisted = Boolean(granted);
      return;
    }
    if (typeof navigator.storage.persisted === 'function') {
      store.storagePersisted = Boolean(await navigator.storage.persisted());
    }
  } catch {
    store.storagePersisted = null;
  }
}

async function bootstrap() {
  void requestPersistentBrowserStorage();

  try {
    store.serverState = await api.getState();
  } catch (error) {
    console.error('Failed to load app state:', error);
    showToast('Could not connect to server. Running with offline defaults.', 'error');
    store.serverState = {
      profile: {
        shortDeviceTag: 'OFFLINE',
        name: 'Guest',
        handle: '@guest',
        rawHandle: 'guest',
        isDiscoverable: true,
        isGuest: true,
        email: null,
        walletPoints: 50,
        goalTargetPoints: 500,
        onboardingCompleted: true,
        linkedDevicesCount: 1
      },
      weekly: { points: 0, savedKg: 0, tripsCount: 0, dateRange: 'THIS WEEK' },
      lifetime: { points: 0, savedKg: 0, tripsCount: 0 },
      activeTrip: null,
      recentTrips: [],
      ledger: [],
      redemptions: [],
      rewardCatalog: [],
      challenges: [],
      friends: [],
      friendRequests: { incoming: [], outgoing: [] }
    };
  }

  const rawHash = window.location.hash.replace(/^#/, '');
  const [hashScreen, hashQuery = ''] = rawHash.split('?');
  const hashParams = new URLSearchParams(hashQuery);
  let verifyStatus = hashParams.get('verify');
  const magicToken = hashParams.get('magicToken');

  if (magicToken) {
    try {
      const verified = await api.verifyEmailAuth({ token: magicToken });
      store.serverState = verified.state;
      verifyStatus = verified.action || 'upgraded';
    } catch {
      verifyStatus = 'expired';
    }
  }

  const allowedInitial = [
    'map',
    'compare',
    'route',
    'active-trip',
    'rewards',
    'together',
    'profile',
    'impact-guide'
  ];
  if (allowedInitial.includes(hashScreen)) {
    store.currentScreen = hashScreen;
  } else if (store.serverState.activeTrip) {
    store.currentScreen = 'active-trip';
  }

  if (verifyStatus || magicToken) {
    history.replaceState(null, '', `#${store.currentScreen}`);
  }

  renderCurrentView();

  if (verifyStatus === 'upgraded' || verifyStatus === 'ok') {
    showToast('Email verified. Your progress is now synced online!', 'success');
  } else if (verifyStatus === 'merged') {
    showToast('Welcome back! Your guest progress was merged into your account.', 'success');
  } else if (verifyStatus === 'switched') {
    showToast('Signed into your online account on this device!', 'success');
  } else if (verifyStatus === 'expired') {
    showToast('That verification link has expired. Request a fresh one anytime.', 'error');
  }

  if (!store.serverState.profile.onboardingCompleted) {
    openSheet(sheetRootEl, 'welcome');
  }
}

void bootstrap();
