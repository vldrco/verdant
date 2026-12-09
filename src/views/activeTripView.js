import {
  interpolatePolyline,
  mountActiveTripMap,
  updateActiveRoutePolyline,
  updateActiveTripBeaconCoord
} from '../components/mapWidget.js';
import { api } from '../services/api.js';
import {
  estimateProgressFromCoordinates,
  formatArrivalFromNow,
  formatCo2,
  formatCurrency,
  formatDuration
} from '../services/routing.js';
import { store } from '../state/store.js';
import { escapeHtml } from '../components/chrome.js';

function formatElapsedTimer(startedAtIso) {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(startedAtIso).getTime()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getCurrentStepForProgress(mode, progressFraction) {
  const steps = mode.steps || [];
  if (steps.length === 0) {
    return { title: 'Continue toward destination', subtext: 'Following route guidance.' };
  }
  const index = Math.min(steps.length - 1, Math.floor(progressFraction * steps.length));
  const step = steps[index];
  const nextStep = steps[index + 1];
  return {
    title: step.label,
    subtext: nextStep ? `Next: ${nextStep.label}` : 'Approaching destination'
  };
}

export function stopLiveTripTrackers() {
  if (store.liveClockTimerId) {
    clearInterval(store.liveClockTimerId);
    store.liveClockTimerId = null;
  }
  if (store.gpsWatchId !== null && 'geolocation' in navigator) {
    navigator.geolocation.clearWatch(store.gpsWatchId);
    store.gpsWatchId = null;
  }
}

export function renderActiveTripView(container) {
  const trip = store.serverState?.activeTrip;
  if (!trip) return;

  stopLiveTripTrackers();

  const { origin, destination, mode, distanceKm, startedAt, progressFraction, lastLat, lastLng } = trip;
  const remainingMin = Math.max(1, Math.round(mode.durationMin * (1 - progressFraction)));
  const etaClock = formatArrivalFromNow(remainingMin);
  const stepHint = getCurrentStepForProgress(mode, progressFraction);

  container.innerHTML = `
    <section class="app-screen" aria-label="On your way">
      <div class="screen-scroll-body">
        <div class="page-header">
          <h1 class="page-title">On your way.</h1>
          <p class="page-subtitle">
            ${escapeHtml(origin.name)} → ${escapeHtml(destination.name)} · Elapsed <span id="active-elapsed-clock">${formatElapsedTimer(startedAt)}</span>
          </p>
        </div>

        <div class="interactive-map-card interactive-map-card--active">
          <div id="active-trip-map" style="width:100%;height:100%;"></div>
          <span class="route-map-pill" id="active-map-pill">
            ${escapeHtml(mode.label.toUpperCase())} · ${distanceKm} KM
          </span>
        </div>

        <div class="guidance-panel">
          <div class="guidance-top-row">
            <div>
              <div class="guidance-eta" id="active-eta">${escapeHtml(formatDuration(remainingMin))}</div>
              <div class="guidance-arrival-meta" id="active-arrival-meta">
                Est. arrival ${escapeHtml(etaClock)} · ${escapeHtml(mode.label)}
              </div>
            </div>
            <span class="points-pending-pill">+${mode.points} pts on arrival</span>
          </div>

          <div class="guidance-progress-track">
            <div
              class="guidance-progress-fill"
              id="active-progress-fill"
              style="width: ${Math.max(6, Math.round(progressFraction * 100))}%"
            ></div>
          </div>

          <h2 class="guidance-instruction" id="active-instruction">${escapeHtml(stepHint.title)}</h2>
          <p class="guidance-subtext" id="active-subtext">${escapeHtml(stepHint.subtext)}</p>

          <div class="guidance-metrics-card">
            <div class="guidance-metric-column guidance-metric-column--cost">
              <div class="guidance-cost-value">${escapeHtml(formatCurrency(mode.costEur))}</div>
              <div class="guidance-metric-caption">${escapeHtml(mode.costCaption)}</div>
            </div>
            <div class="guidance-metric-divider" aria-hidden="true"></div>
            <div class="guidance-metric-column guidance-metric-column--emissions">
              <div class="guidance-co2-value">${escapeHtml(formatCo2(mode.co2Kg))}</div>
              <div class="guidance-metric-caption">${mode.co2SavedKg} kg saved vs car · trip total</div>
            </div>
          </div>
        </div>

        <div class="active-trip-actions">
          <button
            type="button"
            class="primary-action-button"
            id="active-trip-cta-button"
            data-action="complete-active-trip"
          >
            Arrive &amp; finish trip
          </button>

          <div class="active-trip-secondary-row">
            <button type="button" class="inline-muted-button" data-action="navigate" data-target="map">
              Back to map
            </button>
            <button type="button" class="inline-muted-button" data-action="open-sheet" data-sheet="confirm-cancel-trip">
              Cancel trip
            </button>
          </div>
        </div>
      </div>
    </section>
  `;

  mountActiveTripMap(document.getElementById('active-trip-map'), {
    origin,
    destination,
    polyline: mode.polyline,
    modeId: mode.id,
    legs: mode.legs || null,
    fractionAlongRoute: progressFraction,
    liveLat: lastLat,
    liveLng: lastLng
  });

  // Upgrade street polyline only for road modes (walk, bike, car), never overwriting rail/metro tracks
  if (!mode.isStreetSnapped && mode.id !== 'rail' && mode.id !== 'metro') {
    api
      .getRouteGeometry(origin, destination, mode.id)
      .then((geo) => {
        if (geo.source === 'osrm' && Array.isArray(geo.coordinates) && store.currentScreen === 'active-trip') {
          mode.polyline = geo.coordinates;
          mode.isStreetSnapped = true;
          updateActiveRoutePolyline(geo.coordinates, trip.progressFraction, { modeId: mode.id });
        }
      })
      .catch(() => {});
  }

  // Live elapsed clock + time-based progress update every second
  store.liveClockTimerId = setInterval(() => {
    const active = store.serverState?.activeTrip;
    if (!active || store.currentScreen !== 'active-trip') {
      stopLiveTripTrackers();
      return;
    }

    const elapsedEl = document.getElementById('active-elapsed-clock');
    if (elapsedEl) {
      elapsedEl.textContent = formatElapsedTimer(active.startedAt);
    }

    // Smoothly estimate progress from elapsed time when GPS hasn't moved
    if (store.liveGpsStatus !== 'tracking') {
      const elapsedMin = (Date.now() - new Date(active.startedAt).getTime()) / 60000;
      const estimatedProgress = Math.min(0.96, Math.max(active.progressFraction, elapsedMin / Math.max(1, active.mode.durationMin)));
      active.progressFraction = estimatedProgress;
      const fillEl = document.getElementById('active-progress-fill');
      const etaEl = document.getElementById('active-eta');
      const remMin = Math.max(1, Math.round(active.mode.durationMin * (1 - estimatedProgress)));
      if (fillEl) fillEl.style.width = `${Math.max(6, Math.round(estimatedProgress * 100))}%`;
      if (etaEl) etaEl.textContent = formatDuration(remMin);

      const pos = interpolatePolyline(active.mode.polyline, estimatedProgress);
      updateActiveTripBeaconCoord(pos[0], pos[1]);
    }
  }, 1000);

  // Live browser GPS tracking via watchPosition when available
  if ('geolocation' in navigator) {
    let lastPersistedAt = 0;
    store.gpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const active = store.serverState?.activeTrip;
        if (!active || store.currentScreen !== 'active-trip') return;

        const { latitude, longitude } = pos.coords;
        const distFromLisbon = Math.abs(latitude - 38.7223) + Math.abs(longitude - -9.1393);
        if (distFromLisbon > 0.6) return;

        store.liveGpsStatus = 'tracking';
        const { remainingKm, progressFraction: gpsProgress } = estimateProgressFromCoordinates(
          active.origin,
          active.destination,
          latitude,
          longitude
        );

        active.progressFraction = gpsProgress;
        active.lastLat = latitude;
        active.lastLng = longitude;

        const badgeEl = document.getElementById('active-gps-badge');
        const pillEl = document.getElementById('active-map-pill');
        const fillEl = document.getElementById('active-progress-fill');
        const instrEl = document.getElementById('active-instruction');
        const subEl = document.getElementById('active-subtext');

        if (badgeEl) badgeEl.textContent = 'GPS LIVE';
        if (pillEl) pillEl.textContent = `${remainingKm} KM REMAINING`;
        if (fillEl) fillEl.style.width = `${Math.max(6, Math.round(gpsProgress * 100))}%`;

        const hint = getCurrentStepForProgress(active.mode, gpsProgress);
        if (instrEl) instrEl.textContent = remainingKm <= 0.12 ? `Arrived at ${active.destination.name}` : hint.title;
        if (subEl) subEl.textContent = remainingKm <= 0.12 ? 'Tap Arrive & finish trip to claim your points.' : hint.subtext;

        updateActiveTripBeaconCoord(latitude, longitude);

        // Persist GPS progress at most once every 12 seconds
        if (Date.now() - lastPersistedAt > 12000) {
          lastPersistedAt = Date.now();
          api.updateActiveTrip({ progressFraction: gpsProgress, lat: latitude, lng: longitude }).catch(() => {});
        }
      },
      () => {
        store.liveGpsStatus = 'unavailable';
      },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 10000 }
    );
  }
}
