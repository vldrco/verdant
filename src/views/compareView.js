import { api } from '../services/api.js';
import { applyStreetRouteData, formatCo2 } from '../services/routing.js';
import { store } from '../state/store.js';
import { escapeHtml, renderPageHeader } from '../components/chrome.js';

function renderLineBadgesRow(mode) {
  if (!Array.isArray(mode.lineBadges) || mode.lineBadges.length === 0) return '';
  return `
    <div class="compare-transit-badges">
      ${mode.lineBadges
        .map((badge, idx) => {
          const textColor = String(badge.color || '').toLowerCase() === '#eab308' ? '#183f32' : '#ffffff';
          const sep = idx > 0 ? '<span class="compare-transit-arrow" aria-hidden="true">›</span>' : '';
          return `${sep}<span class="transit-line-pill" style="background-color:${escapeHtml(badge.color)};color:${textColor}">${escapeHtml(badge.label)}</span>`;
        })
        .join('')}
    </div>
  `;
}

function renderModeCardsMarkup(plan) {
  const modeOrder = ['walk', 'bike', 'rail', 'car'];
  return modeOrder
    .map((modeId) => {
      const mode = plan.modes[modeId];
      const isSelected = mode.id === store.selectedModeId;
      const pillClass = mode.points > 0 ? 'points-pill--lime' : 'points-pill--muted';
      return `
        <button
          type="button"
          class="mode-comparison-card${isSelected ? ' is-selected' : ''}"
          data-action="select-mode"
          data-mode="${mode.id}"
        >
          <div class="mode-card-header">
            <span class="mode-card-name">${escapeHtml(mode.label)}</span>
            <span class="mode-card-kicker">${escapeHtml(mode.kicker)}</span>
          </div>
          ${renderLineBadgesRow(mode)}
          <div class="mode-card-impact-row">
            <span class="mode-card-co2">${escapeHtml(formatCo2(mode.co2Kg))}</span>
            <span class="points-pill ${pillClass}">+${mode.points} points</span>
          </div>
          <div class="mode-card-footer">
            <span>${escapeHtml(mode.costSummary)}</span>
            <span>${escapeHtml(mode.durationLabel)}</span>
          </div>
        </button>
      `;
    })
    .join('');
}

export function renderCompareView(container) {
  const plan = store.computedPlan;

  container.innerHTML = `
    <section class="app-screen" aria-label="Compare routes">
      <div class="screen-scroll-body">
        ${renderPageHeader({
          title: 'Make the full trade-off.',
          subtitle: 'Impact, points, price and time. Side by side.',
          backTarget: 'map'
        })}

        <div class="route-summary-block">
          <div class="compare-route-bar">
            <button
              type="button"
              class="compare-route-edit-button"
              data-action="open-sheet"
              data-sheet="destination-search"
            >
              <h2 class="route-summary-heading">
                ${escapeHtml(plan.origin.name)} → ${escapeHtml(plan.destination.name)}
              </h2>
              <p class="route-summary-meta" id="compare-summary-meta">
                Today · Leave ${escapeHtml(plan.departureLabel)} · ${plan.distanceKm} km · Tap to edit
              </p>
            </button>
            <button
              type="button"
              class="swap-route-button"
              data-action="swap-compare-route"
              aria-label="Swap origin and destination"
            >
              ⇅
            </button>
          </div>
        </div>

        <div class="mode-cards-list" id="compare-mode-cards">
          ${renderModeCardsMarkup(plan)}
        </div>

        <div class="compare-footnote">
          <p>Car baseline: ${plan.distanceKm} km × 0.20 kg CO₂e / km = ${plan.carBaselineCo2} kg.</p>
          <p>Operational emissions and fare estimates · Tickets are bought separately.</p>
        </div>
      </div>
    </section>
  `;

  // Enrich Walk, Bike, and Car with live OSRM street distances/durations in background
  const snapshotOriginId = plan.origin.id;
  const snapshotDestId = plan.destination.id;
  ['walk', 'bike', 'car'].forEach((modeId) => {
    if (plan.modes[modeId].isStreetSnapped) return;
    api
      .getRouteGeometry(plan.origin, plan.destination, modeId)
      .then((geo) => {
        if (
          store.currentScreen !== 'compare' ||
          store.originId !== snapshotOriginId ||
          store.destinationId !== snapshotDestId
        ) {
          return;
        }
        if (applyStreetRouteData(plan, modeId, geo)) {
          const cardsEl = document.getElementById('compare-mode-cards');
          if (cardsEl) {
            cardsEl.innerHTML = renderModeCardsMarkup(plan);
          }
        }
      })
      .catch(() => {
        // Fallback estimates remain visible
      });
  });
}
