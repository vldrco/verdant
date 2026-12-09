import { mountRoutePreviewMap, updateActiveRoutePolyline } from '../components/mapWidget.js';
import { api } from '../services/api.js';
import {
  applyStreetRouteData,
  formatCo2,
  formatCurrency,
  rebuildTransitPolylineFromLegs
} from '../services/routing.js';
import { store } from '../state/store.js';
import { escapeHtml, renderPageHeader } from '../components/chrome.js';

function getContrastTextColor(hexColor) {
  return String(hexColor || '').toLowerCase() === '#eab308' ? '#183f32' : '#ffffff';
}

function renderItineraryHtml(mode) {
  const savingsText =
    mode.co2SavedKg > 0
      ? `${mode.co2SavedKg} kg less CO₂e than driving this route.`
      : 'Solo-car baseline for this journey.';

  const rewardBannerText =
    mode.points > 0
      ? `+${mode.points} points on arrival toward your next travel reward.`
      : 'No points for solo driving. Trip tracking is still available.';

  return `
    <h2 class="itinerary-title">${escapeHtml(mode.routeTitle)}</h2>
    <p class="itinerary-metrics">${escapeHtml(formatCurrency(mode.costEur))}  ·  ${escapeHtml(formatCo2(mode.co2Kg))}  ·  Arrive ${escapeHtml(mode.arrivalTime)}</p>
    <p class="itinerary-savings">${escapeHtml(savingsText)}</p>

    <ol class="itinerary-steps-list">
      ${mode.steps
        .map((step, index) => {
          const badgeStyle = step.badgeColor
            ? `style="background-color:${escapeHtml(step.badgeColor)};color:${getContrastTextColor(step.badgeColor)}"`
            : '';
          const stepBadgeStyle = step.badgeColor
            ? `style="background-color:${escapeHtml(step.badgeColor)};color:${getContrastTextColor(step.badgeColor)}"`
            : '';
          return `
            <li class="itinerary-step-item${step.highlighted ? ' is-highlighted' : ''}">
              <span class="itinerary-step-badge" ${stepBadgeStyle}>${index + 1}</span>
              <div class="itinerary-step-body">
                <div class="itinerary-step-main-row">
                  ${
                    step.badgeLabel
                      ? `<span class="transit-line-pill" ${badgeStyle}>${escapeHtml(step.badgeLabel)}</span>`
                      : ''
                  }
                  <span class="itinerary-step-label">${escapeHtml(step.label)}</span>
                </div>
                ${
                  step.sublabel
                    ? `<span class="itinerary-step-sublabel">${escapeHtml(step.sublabel)}</span>`
                    : ''
                }
              </div>
              <span class="itinerary-step-duration">${escapeHtml(step.duration)}</span>
            </li>
          `;
        })
        .join('')}
    </ol>

    <div class="itinerary-reward-banner">${escapeHtml(rewardBannerText)}</div>
  `;
}

export function renderRouteView(container) {
  const plan = store.computedPlan;
  const mode = plan.modes[store.selectedModeId] || plan.modes.walk;

  container.innerHTML = `
    <section class="app-screen" aria-label="Route details">
      <div class="screen-scroll-body">
        ${renderPageHeader({
          title: 'Know before you go.',
          subtitle: 'Your route, cost and reward in one place.',
          backTarget: 'compare'
        })}

        <div class="interactive-map-card interactive-map-card--preview">
          <div id="route-preview-map" style="width:100%;height:100%;"></div>
          <span class="route-map-pill" id="route-preview-pill">
            ${mode.distanceKm || plan.distanceKm} KM · ${escapeHtml(mode.label.toUpperCase())}
          </span>
        </div>

        <div class="itinerary-section" id="route-itinerary-container">
          ${renderItineraryHtml(mode)}
        </div>

        <div class="route-start-actions">
          <button type="button" class="primary-action-button" data-action="start-trip">
            Start trip
          </button>
          <div class="action-footnote">
            <p>Buy any public transport ticket separately before boarding.</p>
          </div>
        </div>
      </div>
    </section>
  `;

  mountRoutePreviewMap(document.getElementById('route-preview-map'), {
    origin: plan.origin,
    destination: plan.destination,
    polyline: mode.polyline,
    modeId: mode.id,
    legs: mode.legs || null
  });

  if (!mode.isStreetSnapped) {
    const requestedModeId = mode.id;
    const requestedOriginId = plan.origin.id;
    const requestedDestId = plan.destination.id;

    if (requestedModeId === 'rail' && Array.isArray(mode.legs) && mode.legs.length > 0) {
      // Snap only the short walking/transfer legs via OSRM foot, keeping Metro/CP tracks untouched
      const walkingLegs = mode.legs.filter(
        (leg) =>
          (leg.kind === 'walk' || leg.kind === 'transfer') &&
          Array.isArray(leg.coordinates) &&
          leg.coordinates.length === 2 &&
          leg.distanceKm >= 0.12
      );
      if (walkingLegs.length > 0) {
        Promise.all(
          walkingLegs.map(async (leg) => {
            const [start, end] = leg.coordinates;
            try {
              const geo = await api.getRouteGeometry(
                { lat: start[0], lng: start[1] },
                { lat: end[0], lng: end[1] },
                'walk'
              );
              if (geo.source === 'osrm' && Array.isArray(geo.coordinates) && geo.coordinates.length >= 2) {
                leg.coordinates = geo.coordinates;
                return true;
              }
            } catch {
              // Keep direct walking connector
            }
            return false;
          })
        ).then((results) => {
          mode.isStreetSnapped = true;
          if (
            results.some(Boolean) &&
            store.currentScreen === 'route' &&
            store.selectedModeId === requestedModeId &&
            store.originId === requestedOriginId &&
            store.destinationId === requestedDestId
          ) {
            rebuildTransitPolylineFromLegs(mode);
            updateActiveRoutePolyline(mode.polyline, null, { modeId: 'rail', legs: mode.legs });
          }
        });
      } else {
        mode.isStreetSnapped = true;
      }
    } else {
      api
        .getRouteGeometry(plan.origin, plan.destination, mode.id)
        .then((geo) => {
          if (
            store.currentScreen === 'route' &&
            store.selectedModeId === requestedModeId &&
            store.originId === requestedOriginId &&
            store.destinationId === requestedDestId &&
            applyStreetRouteData(plan, requestedModeId, geo)
          ) {
            updateActiveRoutePolyline(mode.polyline, null, { modeId: mode.id });
            const itineraryEl = document.getElementById('route-itinerary-container');
            const pillEl = document.getElementById('route-preview-pill');
            if (itineraryEl) itineraryEl.innerHTML = renderItineraryHtml(mode);
            if (pillEl) {
              pillEl.textContent = `${mode.distanceKm} KM · ${mode.label.toUpperCase()}`;
            }
          }
        })
        .catch(() => {
          // Keep fallback itinerary
        });
    }
  }
}
