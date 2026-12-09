import { formatCo2, formatCurrency, formatDuration } from '../services/routing.js';
import { store } from '../state/store.js';
import { escapeHtml, renderPageHeader } from '../components/chrome.js';

export function renderTripCompleteView(container) {
  const completed = store.lastCompletedTrip;
  const weekly = store.serverState?.weekly || { points: 0, savedKg: 0 };

  if (!completed) return;

  const { tripRecord, modeLabel } = completed;
  const isGreen = tripRecord.points_earned > 0;
  const sharedHeadline = isGreen
    ? `You added ${tripRecord.distance_km} km of low-carbon travel this week`
    : 'Car trip logged to your weekly summary';

  const rewardKicker = isGreen ? 'POINTS ADDED TO YOUR WALLET' : 'JOURNEY TRACKED';

  let feedbackHtml = `
    <div class="journey-feedback-section">
      <h2 class="feedback-heading">How did this journey feel?</h2>
      <div class="feedback-buttons-row">
        <button type="button" class="feedback-choice-button" data-action="submit-feedback" data-feedback="positive">
          Smooth journey
        </button>
        <button type="button" class="feedback-choice-button" data-action="submit-feedback" data-feedback="negative">
          Could be better
        </button>
      </div>
      <p class="feedback-caption">Optional · helps tailor future route suggestions</p>
    </div>
  `;

  if (tripRecord.feedback === 'positive') {
    feedbackHtml = `
      <div class="journey-feedback-section">
        <div class="feedback-confirmation-card">
          <h2 class="feedback-confirmation-title">Glad it went smoothly.</h2>
          <p class="feedback-confirmation-subtitle">Thanks for sharing your feedback.</p>
        </div>
      </div>
    `;
  } else if (tripRecord.feedback === 'negative') {
    feedbackHtml = `
      <div class="journey-feedback-section">
        <div class="feedback-confirmation-card">
          <h2 class="feedback-confirmation-title">Thanks for letting us know.</h2>
          <p class="feedback-confirmation-subtitle">Your feedback helps improve future route suggestions.</p>
        </div>
      </div>
    `;
  }

  container.innerHTML = `
    <section class="app-screen" aria-label="Trip complete">
      <div class="screen-scroll-body">
        ${renderPageHeader({
          title: 'Your journey, counted.',
          subtitle: 'Added to your wallet and weekly summary.'
        })}

        <div class="shared-impact-banner">
          <span class="shared-impact-kicker">YOUR IMPACT</span>
          <p class="shared-impact-headline">${escapeHtml(sharedHeadline)}</p>
        </div>

        <div class="earned-reward-card">
          <div class="earned-reward-top-row">
            <span class="earned-reward-kicker">${rewardKicker}</span>
            <button type="button" class="inline-text-link" data-action="navigate" data-target="rewards">
              See your points
            </button>
          </div>
          <div class="earned-reward-points">+${tripRecord.points_earned} points</div>
          <p class="earned-reward-summary">
            ${escapeHtml(modeLabel)} to ${escapeHtml(tripRecord.destination_name)} · ${escapeHtml(
              formatDuration(tripRecord.duration_min)
            )}
          </p>
        </div>

        <div class="trip-impact-card">
          <div class="trip-impact-metrics-row">
            <div class="trip-impact-col">
              <div class="trip-impact-cost">${escapeHtml(formatCurrency(tripRecord.cost_eur))}</div>
              <div class="trip-impact-label">${tripRecord.cost_eur > 0 ? 'Estimated fare/cost' : 'Free'}</div>
            </div>
            <div class="trip-impact-col">
              <div class="trip-impact-co2">${escapeHtml(formatCo2(tripRecord.co2_kg))}</div>
              <div class="trip-impact-label">Operational estimate</div>
            </div>
          </div>
          <div class="trip-impact-divider"></div>
          <p class="trip-impact-baseline">${tripRecord.co2_saved_kg} kg CO₂e less than driving alone</p>
        </div>

        <div class="weekly-summary-strip">
          <p class="section-kicker">YOUR WEEK, INCLUDING THIS TRIP</p>
          <div class="weekly-summary-values">
            <div class="weekly-summary-metric">
              <span class="weekly-summary-number">${weekly.points}</span>
              <span class="weekly-summary-caption">points this week</span>
            </div>
            <div class="weekly-summary-metric">
              <span class="weekly-summary-number">${weekly.savedKg}</span>
              <span class="weekly-summary-caption">kg CO₂e saved this week</span>
            </div>
          </div>
        </div>

        ${feedbackHtml}

        <div class="complete-next-actions">
          <div class="complete-next-buttons-row">
            <button
              type="button"
              class="primary-action-button primary-action-button--compact"
              data-action="navigate"
              data-target="profile"
            >
              View my week
            </button>
            <button
              type="button"
              class="secondary-action-button secondary-action-button--compact"
              data-action="navigate"
              data-target="map"
            >
              Plan a trip
            </button>
          </div>
        </div>
      </div>
    </section>
  `;
}
