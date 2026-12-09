import { escapeHtml } from './chrome.js';

const TOUR_STEPS = [
  {
    id: 'map-search',
    screen: 'map',
    selector: '.destination-prompt-card',
    badge: 'EXPLORE LISBON',
    title: 'Plan any trip across Lisbon',
    copy: 'Tap "Where to?", tap any Metro or CP station, or tap anywhere on the map to drop a pin and plan your journey.',
    radius: 22
  },
  {
    id: 'map-checkin',
    screen: 'map',
    selector: '.map-quick-action-chip',
    badge: 'TRANSIT TOOLS',
    title: 'Station check-in and live rail lines',
    copy: 'Boarding a train or metro right away? Use Station check-in to start tracking immediately, and toggle Lines below to view Metro and CP corridors.',
    radius: 999
  },
  {
    id: 'compare-modes',
    screen: 'compare',
    selector: '.mode-comparison-card[data-mode="rail"]',
    badge: 'FULL TRADE-OFF',
    title: 'Compare impact, cost, and real routes',
    copy: 'See walking, cycling, real Metro + CP Rail connections, and driving side by side, including exact CO₂e savings, ticket fares, and trip points.',
    radius: 22
  },
  {
    id: 'rewards-wallet',
    screen: 'rewards',
    selector: '.reward-offer-card',
    badge: 'REWARDS WALLET',
    title: 'Turn green trips into real rewards',
    copy: 'You start with 50 welcome points. Every low-carbon journey grows your balance toward scannable rail credits and bike passes.',
    radius: 24
  },
  {
    id: 'together-social',
    screen: 'together',
    selector: '.shared-challenge-card',
    badge: 'TOGETHER',
    title: 'Weekly challenges and your circle',
    copy: 'Join optional weekly challenges to earn bonus points, share your unique @handle, and send friend requests to compare weekly scores.',
    radius: 25
  },
  {
    id: 'profile-sync',
    screen: 'profile',
    selector: '.save-progress-card',
    badge: 'LOGINLESS & PRIVATE',
    title: 'Saved to this device, sync anytime',
    copy: 'No login wall needed. Your account stays tied to this browser automatically, and you can link an email with a one-time code or discard a guest account anytime.',
    radius: 22
  },
  {
    id: 'impact-guide',
    screen: 'impact-guide',
    selector: '.info-icon-button',
    badge: 'OPTIONAL · CO₂E GUIDE',
    title: 'Curious what CO₂e really means?',
    copy: 'Tap the info button in the top bar anytime to explore our quick board on CO₂e emissions, mode comparisons, and Verdant\'s greener mobility goal.',
    radius: 999,
    optionalGuideStep: true
  }
];

let activeState = null;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function positionSpotlightAndCard() {
  if (!activeState) return;
  const { tourRootEl, shellEl, stepIndex } = activeState;
  const step = TOUR_STEPS[stepIndex];
  const ringEl = tourRootEl.querySelector('.tour-spotlight-ring');
  const cardEl = tourRootEl.querySelector('.tour-card');
  if (!ringEl || !cardEl) return;

  const shellRect = shellEl.getBoundingClientRect();
  const targetEl = step.selector ? shellEl.querySelector(step.selector) : null;

  if (!targetEl) {
    ringEl.classList.add('is-hidden');
    tourRootEl.classList.add('tour-overlay--centered');
    cardEl.style.top = '';
    cardEl.style.bottom = '';
    return;
  }

  tourRootEl.classList.remove('tour-overlay--centered');

  // Scroll target neatly into view inside scrollable pages before measuring
  const scrollContainer = targetEl.closest('.screen-scroll-body');
  if (scrollContainer) {
    targetEl.scrollIntoView({ block: 'center', behavior: 'instant' });
  }

  const targetRect = targetEl.getBoundingClientRect();
  const pad = 6;
  const top = clamp(targetRect.top - shellRect.top - pad, 8, shellRect.height - 40);
  const left = clamp(targetRect.left - shellRect.left - pad, 8, shellRect.width - 40);
  const width = Math.min(shellRect.width - left - 8, targetRect.width + pad * 2);
  const height = Math.min(shellRect.height - top - 8, targetRect.height + pad * 2);

  ringEl.classList.remove('is-hidden');
  ringEl.style.top = `${top}px`;
  ringEl.style.left = `${left}px`;
  ringEl.style.width = `${width}px`;
  ringEl.style.height = `${height}px`;
  ringEl.style.borderRadius = `${step.radius || 20}px`;

  // Measure card height and place it in whichever half has more vertical breathing room
  cardEl.style.top = '';
  cardEl.style.bottom = '';
  const cardHeight = cardEl.offsetHeight || 210;
  const spaceAbove = top - 16;
  const spaceBelow = shellRect.height - (top + height) - 16;

  if (spaceBelow >= cardHeight + 14 || spaceBelow >= spaceAbove) {
    const idealTop = clamp(top + height + 14, 16, Math.max(16, shellRect.height - cardHeight - 16));
    cardEl.style.top = `${idealTop}px`;
  } else {
    const idealBottom = clamp(
      shellRect.height - top + 14,
      16,
      Math.max(16, shellRect.height - cardHeight - 16)
    );
    cardEl.style.bottom = `${idealBottom}px`;
  }
}

function renderActiveStep() {
  if (!activeState) return;
  const { tourRootEl, stepIndex, onNavigate } = activeState;
  const step = TOUR_STEPS[stepIndex];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === TOUR_STEPS.length - 1;

  onNavigate(step.screen);

  const dotsHtml = TOUR_STEPS.map(
    (s, idx) =>
      `<span class="tour-progress-dot${idx === stepIndex ? ' is-active' : idx < stepIndex ? ' is-done' : ''}"></span>`
  ).join('');

  tourRootEl.innerHTML = `
    <div class="tour-spotlight-ring is-hidden" aria-hidden="true"></div>
    <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-step-title">
      <div class="tour-card-top">
        <span class="tour-step-badge">${escapeHtml(step.badge)}</span>
        <div class="tour-card-top-right">
          <span class="tour-step-counter">${stepIndex + 1} / ${TOUR_STEPS.length}</span>
          ${
            !isLast
              ? `<button type="button" class="tour-skip-link" data-action="tour-skip">Skip</button>`
              : ''
          }
        </div>
      </div>
      <h2 class="tour-card-title" id="tour-step-title">${escapeHtml(step.title)}</h2>
      <p class="tour-card-copy">${escapeHtml(step.copy)}</p>

      <div class="tour-card-footer">
        <div class="tour-progress-dots" aria-hidden="true">${dotsHtml}</div>
        <div class="tour-card-actions">
          ${
            step.optionalGuideStep
              ? `
                <button type="button" class="tour-ghost-button" data-action="tour-open-guide">
                  Read guide
                </button>
                <button type="button" class="tour-next-button" data-action="tour-finish">
                  Start exploring
                </button>
              `
              : `
                ${
                  !isFirst
                    ? `<button type="button" class="tour-ghost-button" data-action="tour-prev">Back</button>`
                    : ''
                }
                <button
                  type="button"
                  class="tour-next-button"
                  data-action="${isLast ? 'tour-finish' : 'tour-next'}"
                >
                  ${isLast ? "Let's go" : 'Next'}
                </button>
              `
          }
        </div>
      </div>
    </div>
  `;

  // Wait two animation frames so Leaflet/layout finishes painting before spotlight measurement
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      positionSpotlightAndCard();
    });
  });
}

function handleResize() {
  if (activeState) {
    positionSpotlightAndCard();
  }
}

export function isTourActive() {
  return Boolean(activeState);
}

export function startAppTour({ tourRootEl, shellEl, onNavigate, onComplete, returnScreen = 'map' }) {
  if (!tourRootEl || !shellEl) return;

  activeState = {
    tourRootEl,
    shellEl,
    onNavigate,
    onComplete,
    returnScreen,
    stepIndex: 0
  };

  tourRootEl.classList.remove('is-hidden');
  tourRootEl.setAttribute('aria-hidden', 'false');
  window.addEventListener('resize', handleResize);
  renderActiveStep();
}

export function nextTourStep() {
  if (!activeState) return;
  if (activeState.stepIndex < TOUR_STEPS.length - 1) {
    activeState.stepIndex += 1;
    renderActiveStep();
  } else {
    endAppTour({ completed: true });
  }
}

export function prevTourStep() {
  if (!activeState) return;
  if (activeState.stepIndex > 0) {
    activeState.stepIndex -= 1;
    renderActiveStep();
  }
}

export function endAppTour({ completed = false, targetScreen = null } = {}) {
  if (!activeState) return;
  const { tourRootEl, onNavigate, onComplete, returnScreen } = activeState;
  activeState = null;

  window.removeEventListener('resize', handleResize);
  tourRootEl.classList.add('is-hidden');
  tourRootEl.classList.remove('tour-overlay--centered');
  tourRootEl.setAttribute('aria-hidden', 'true');
  tourRootEl.innerHTML = '';

  const destination = targetScreen || (completed ? 'map' : returnScreen);
  onNavigate(destination);
  if (onComplete) onComplete({ completed, targetScreen: destination });
}
