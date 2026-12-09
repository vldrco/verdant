import { store } from '../state/store.js';
import { escapeHtml, renderActiveTripBanner, renderPageHeader } from '../components/chrome.js';

export function renderImpactGuideView(container) {
  const lifetime = store.serverState?.lifetime || { savedKg: 0, tripsCount: 0 };
  const hasSavings = lifetime.savedKg > 0;
  const equivalentKmNotDriven = Math.round(lifetime.savedKg / 0.2);

  const modeComparisons = [
    {
      label: 'Walking',
      valueLabel: '0 kg CO₂e',
      tag: 'Zero emissions',
      pct: 2,
      barClass: 'impact-bar-fill--zero'
    },
    {
      label: 'Cycling',
      valueLabel: '0 kg CO₂e',
      tag: 'Zero emissions',
      pct: 2,
      barClass: 'impact-bar-fill--zero'
    },
    {
      label: 'Metro & CP Rail',
      valueLabel: '0.40 kg CO₂e',
      tag: '80% less than car',
      pct: 20,
      barClass: 'impact-bar-fill--transit'
    },
    {
      label: 'Driving alone (car)',
      valueLabel: '2.00 kg CO₂e',
      tag: 'Solo-car baseline',
      pct: 100,
      barClass: 'impact-bar-fill--car'
    }
  ];

  container.innerHTML = `
    <section class="app-screen" aria-label="CO2e and Verdant guide">
      <div class="screen-scroll-body">
        ${renderActiveTripBanner()}

        ${renderPageHeader({
          title: 'Small trips, real impact.',
          subtitle: 'What CO₂e means, how transport compares, and why Verdant exists.'
        })}

        <div class="impact-mission-card">
          <span class="shared-challenge-kicker">WHY VERDANT EXISTS</span>
          <h2 class="impact-mission-title">Greener urban mobility, made practical.</h2>
          <p class="impact-mission-copy">
            Short and medium city trips make up a major share of daily transport emissions. Verdant puts travel time, cost, and carbon impact side by side before you leave so swapping even a few solo car rides a week adds up across Lisbon.
          </p>
          <div class="impact-personal-strip">
            ${
              hasSavings
                ? `Your progress so far: <strong>${lifetime.savedKg} kg CO₂e saved</strong> across ${lifetime.tripsCount} ${
                    lifetime.tripsCount === 1 ? 'trip' : 'trips'
                  } (like skipping ~${equivalentKmNotDriven} km of solo driving).`
                : 'Every solo car trip replaced with walking, cycling, metro, or rail starts lowering your footprint immediately.'
            }
          </div>
        </div>

        <div class="impact-board-card">
          <span class="section-kicker">THE BASICS</span>
          <h2 class="impact-board-heading">What is CO₂e?</h2>
          <p class="impact-board-copy">
            <strong>CO₂e (carbon dioxide equivalent)</strong> combines carbon dioxide and other greenhouse gases released by burning fuel into one simple weight measured in kilograms. Comparing modes in kg CO₂e lets you see the true climate cost of a trip at a glance.
          </p>

          <div class="impact-facts-grid">
            <div class="impact-fact-tile">
              <span class="impact-fact-value">5 km</span>
              <span class="impact-fact-label">driven alone in an average car creates ~1 kg CO₂e</span>
            </div>
            <div class="impact-fact-tile">
              <span class="impact-fact-value">~500 L</span>
              <span class="impact-fact-label">volume of CO₂ gas in a single kilogram</span>
            </div>
            <div class="impact-fact-tile">
              <span class="impact-fact-value">~21 kg</span>
              <span class="impact-fact-label">CO₂ absorbed by one mature tree in a full year</span>
            </div>
          </div>
        </div>

        <div class="impact-board-card impact-comparison-card">
          <span class="section-kicker">SIDE-BY-SIDE COMPARISON</span>
          <h2 class="impact-board-heading">A typical 10 km Lisbon trip</h2>
          <p class="impact-board-copy">
            Operational emissions for a 10 km cross-city ride (such as Alameda to Belém or Amadora):
          </p>

          <ul class="impact-bars-list">
            ${modeComparisons
              .map(
                (item) => `
                  <li class="impact-bar-row">
                    <div class="impact-bar-header">
                      <span class="impact-bar-mode">${escapeHtml(item.label)}</span>
                      <span class="impact-bar-val">${escapeHtml(item.valueLabel)}</span>
                    </div>
                    <div class="impact-bar-track">
                      <div class="impact-bar-fill ${item.barClass}" style="width: ${item.pct}%"></div>
                    </div>
                    <span class="impact-bar-tag">${escapeHtml(item.tag)}</span>
                  </li>
                `
              )
              .join('')}
          </ul>

          <p class="impact-board-footnote">
            Verdant estimates 0.20 kg CO₂e/km for solo urban driving and 0.04 kg CO₂e/km for electric metro and suburban rail. Walking and cycling produce 0 operational tailpipe emissions.
          </p>
        </div>

        <div class="impact-board-card">
          <span class="section-kicker">PUT IT IN PERSPECTIVE</span>
          <h2 class="impact-board-heading">What everyday swaps add up to</h2>

          <ul class="impact-perspective-list">
            <li class="impact-perspective-item">
              <span class="impact-perspective-badge">1 WEEK</span>
              <div>
                <p class="impact-perspective-title">5 car-free commutes (8 km each way)</p>
                <p class="impact-perspective-desc">Saves ~13 to 16 kg CO₂e, roughly equal to avoiding 70 km of solo driving.</p>
              </div>
            </li>
            <li class="impact-perspective-item">
              <span class="impact-perspective-badge">1 SEASON</span>
              <div>
                <p class="impact-perspective-title">100 kg CO₂e saved over a few months</p>
                <p class="impact-perspective-desc">Matches the yearly carbon absorption of nearly 5 mature urban trees.</p>
              </div>
            </li>
            <li class="impact-perspective-item">
              <span class="impact-perspective-badge">CITY AIR</span>
              <div>
                <p class="impact-perspective-title">Cleaner, quieter neighborhoods</p>
                <p class="impact-perspective-desc">Fewer cars also cut local street noise, fine particulates (PM₂.₅), and nitrogen dioxide (NO₂).</p>
              </div>
            </li>
          </ul>
        </div>

        <div class="impact-board-card">
          <span class="section-kicker">HOW VERDANT HELPS</span>
          <h2 class="impact-board-heading">Built around simple daily habits</h2>
          <ol class="how-points-list" style="margin-top: 12px;">
            <li class="how-points-item">
              <span class="how-points-index">1</span>
              <span class="how-points-text">Compare real Lisbon Metro, CP Rail, bike, walk, and car routes side by side.</span>
            </li>
            <li class="how-points-item">
              <span class="how-points-index">2</span>
              <span class="how-points-text">Earn wallet points on low-carbon trips and redeem real transit credits and bike passes.</span>
            </li>
            <li class="how-points-item">
              <span class="how-points-index">3</span>
              <span class="how-points-text">Join optional weekly challenges or compare with friends at your own pace, with no login wall.</span>
            </li>
          </ol>
        </div>

        <div class="impact-guide-cta">
          <button
            type="button"
            class="primary-action-button"
            data-action="navigate"
            data-target="map"
          >
            Plan a low-carbon trip
          </button>
        </div>
      </div>
    </section>
  `;
}
