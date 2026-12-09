import { buildCustomPlace, getPlaceById } from '../data/lisbon.js';
import { mountHomeMap, setTransitLayerVisible } from '../components/mapWidget.js';
import { escapeHtml, renderActiveTripBanner } from '../components/chrome.js';
import { showToast } from '../components/toast.js';
import { api } from '../services/api.js';
import { store } from '../state/store.js';

function isWithinGreaterLisbon(lat, lng) {
  const dLat = Math.abs(lat - 38.7223);
  const dLng = Math.abs(lng - -9.1393);
  return dLat <= 0.35 && dLng <= 0.35;
}

export function renderMapView(
  container,
  { onSelectDestination, onOpenCheckIn, onLocationUpdated, onDropPin }
) {
  const origin = getPlaceById(store.originId, store.customPlaces);
  const destination = getPlaceById(store.destinationId, store.customPlaces);
  const transitOn = store.showTransitLayer;

  container.innerHTML = `
    <section class="app-screen app-screen--map" aria-label="Map">
      <div id="home-interactive-map" class="interactive-map-canvas"></div>

      <div class="map-top-pill-row">
        <span class="map-city-chip" id="map-origin-status-chip">From ${escapeHtml(origin.name)}</span>
        <button
          type="button"
          class="map-quick-action-chip"
          data-action="open-sheet"
          data-sheet="station-checkin"
        >
          Station check-in
        </button>
      </div>

      <div class="transit-legend-strip${transitOn ? '' : ' is-hidden'}" id="transit-legend-strip" aria-label="Lisbon transit lines">
        <span class="transit-legend-item"><span class="transit-legend-dot" style="background:#4e84c4"></span>Azul</span>
        <span class="transit-legend-item"><span class="transit-legend-dot" style="background:#eab308"></span>Amarela</span>
        <span class="transit-legend-item"><span class="transit-legend-dot" style="background:#00a98f"></span>Verde</span>
        <span class="transit-legend-item"><span class="transit-legend-dot" style="background:#e11d5a"></span>Vermelha</span>
        <span class="transit-legend-item"><span class="transit-legend-dash"></span>CP Rail</span>
      </div>

      <div class="map-bottom-overlay">
        ${renderActiveTripBanner()}

        ${
          store.droppedPinPreview
            ? `
              <div class="map-pin-preview-card" id="map-pin-preview-card">
                <div class="map-pin-preview-top">
                  <div>
                    <p class="map-pin-preview-title" id="map-pin-preview-title">
                      ${escapeHtml(store.droppedPinPreview.name)}
                    </p>
                    <p class="map-pin-preview-meta" id="map-pin-preview-meta">
                      ${
                        store.droppedPinPreview.isResolving
                          ? 'Looking up street address…'
                          : escapeHtml(store.droppedPinPreview.area)
                      }
                    </p>
                  </div>
                  <button
                    type="button"
                    class="map-pin-dismiss-btn"
                    data-action="dismiss-pin-preview"
                    aria-label="Dismiss pin"
                  >
                    ×
                  </button>
                </div>
                <div class="map-pin-preview-actions">
                  <button type="button" class="map-pin-action-primary" data-action="pin-directions-here">
                    Directions here
                  </button>
                  <button type="button" class="map-pin-action-secondary" data-action="pin-start-here">
                    Start here
                  </button>
                </div>
              </div>
            `
            : ''
        }

        <div class="map-attribution-row">
          <span class="map-attribution-text">© OpenStreetMap · CARTO</span>
          <div class="map-controls-group">
            <button
              type="button"
              class="map-recenter-button${transitOn ? ' map-control-button--active' : ''}"
              id="map-transit-toggle-btn"
              aria-pressed="${transitOn ? 'true' : 'false'}"
            >
              Lines
            </button>
            <button type="button" class="map-recenter-button" id="map-locate-btn">
              Locate
            </button>
            <button type="button" class="map-recenter-button" id="map-recenter-btn">
              Re-center
            </button>
          </div>
        </div>

        <button
          type="button"
          class="destination-prompt-card"
          data-action="open-sheet"
          data-sheet="destination-search"
        >
          <div class="destination-prompt-copy">
            <span class="destination-prompt-text">Where to?</span>
            <span class="destination-prompt-sub">Next: ${escapeHtml(destination.name)} · Tap any station or search</span>
          </div>
          <span class="destination-prompt-chevron" aria-hidden="true">›</span>
        </button>
      </div>
    </section>
  `;

  const mapEl = document.getElementById('home-interactive-map');
  const mapInstance = mountHomeMap(mapEl, {
    originId: store.originId,
    customPlaces: store.customPlaces,
    droppedPinPreview: store.droppedPinPreview,
    showTransitLayer: transitOn,
    onSelectDestination,
    onOpenCheckIn,
    onDropPin,
    onSelectTransitStation: (station) => {
      const stationPlace = buildCustomPlace({
        id: `station-${station.id}`,
        name: station.name,
        area: station.lines.join(' · '),
        lat: station.lat,
        lng: station.lng
      });
      store.registerCustomPlace(stationPlace);
      showToast(`${station.name} (${station.lines.join(' · ')})`, 'info');
      onSelectDestination(stationPlace.id);
    }
  });

  const transitBtn = document.getElementById('map-transit-toggle-btn');
  const legendStrip = document.getElementById('transit-legend-strip');
  if (transitBtn) {
    transitBtn.addEventListener('click', () => {
      store.showTransitLayer = !store.showTransitLayer;
      setTransitLayerVisible(store.showTransitLayer);
      transitBtn.classList.toggle('map-control-button--active', store.showTransitLayer);
      transitBtn.setAttribute('aria-pressed', String(store.showTransitLayer));
      if (legendStrip) {
        legendStrip.classList.toggle('is-hidden', !store.showTransitLayer);
      }
    });
  }

  const recenterBtn = document.getElementById('map-recenter-btn');
  if (recenterBtn && mapInstance) {
    recenterBtn.addEventListener('click', () => {
      const originPlace = getPlaceById(store.originId, store.customPlaces);
      mapInstance.setView([originPlace.lat, originPlace.lng], 13, { animate: true });
    });
  }

  const locateBtn = document.getElementById('map-locate-btn');
  if (locateBtn) {
    locateBtn.addEventListener('click', () => {
      if (!('geolocation' in navigator)) {
        showToast('Location services are unavailable in this browser.', 'error');
        return;
      }

      locateBtn.textContent = 'Locating…';
      locateBtn.disabled = true;

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const { latitude, longitude } = pos.coords;
          if (isWithinGreaterLisbon(latitude, longitude)) {
            const gpsPlace = buildCustomPlace({
              id: 'current-gps',
              name: 'My location',
              lat: latitude,
              lng: longitude
            });
            store.registerCustomPlace(gpsPlace);
            store.originId = 'current-gps';
            if (store.destinationId === 'current-gps') {
              store.destinationId = 'praca-comercio';
            }
            store.recomputeRoutes();
            showToast('Origin updated to your live location.', 'success');
            if (onLocationUpdated) onLocationUpdated();

            api
              .reverseGeocode(latitude, longitude)
              .then((rev) => {
                if (rev?.place?.name && store.originId === 'current-gps') {
                  const enriched = buildCustomPlace({
                    id: 'current-gps',
                    name: rev.place.name,
                    area: `My location · ${rev.place.area}`,
                    lat: latitude,
                    lng: longitude
                  });
                  store.registerCustomPlace(enriched);
                  store.recomputeRoutes();
                  const chip = document.getElementById('map-origin-status-chip');
                  if (chip) chip.textContent = `From ${enriched.name}`;
                }
              })
              .catch(() => {});
          } else {
            locateBtn.textContent = 'Locate';
            locateBtn.disabled = false;
            showToast('Current location is outside Lisbon. Staying on Alameda.', 'info');
            if (mapInstance) mapInstance.setView([38.7372, -9.1338], 13, { animate: true });
          }
        },
        () => {
          locateBtn.textContent = 'Locate';
          locateBtn.disabled = false;
          showToast('Location access declined. Select any origin manually.', 'info');
        },
        { enableHighAccuracy: true, timeout: 5000, maximumAge: 60000 }
      );
    });
  }
}
