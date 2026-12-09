import { store } from '../state/store.js';

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function renderProfileBadge({ clickable = true } = {}) {
  const profile = store.serverState?.profile;
  const isSaved = profile && !profile.isGuest && profile.email;
  const label = isSaved ? 'SAVED' : 'GUEST';
  const savedClass = isSaved ? ' guest-badge-button--saved' : '';

  if (!clickable) {
    return `<span class="guest-badge-button guest-badge-button--static${savedClass}">${label}</span>`;
  }

  return `
    <button
      type="button"
      class="guest-badge-button${savedClass}"
      data-action="navigate"
      data-target="profile"
    >
      ${label}
    </button>
  `;
}

export function renderActiveTripBanner() {
  const active = store.serverState?.activeTrip;
  if (!active || store.currentScreen === 'active-trip') return '';

  return `
    <button
      type="button"
      class="active-trip-resume-banner"
      data-action="navigate"
      data-target="active-trip"
    >
      <span>
        <span class="active-trip-resume-kicker">JOURNEY IN PROGRESS</span>
        <span class="active-trip-resume-title">
          ${escapeHtml(active.origin.name)} → ${escapeHtml(active.destination.name)}
        </span>
      </span>
      <span class="active-trip-resume-cta">Resume</span>
    </button>
  `;
}

export function renderTopBar(container, currentScreen) {
  if (!container) return;

  const isMap = currentScreen === 'map';
  const isImpactGuide = currentScreen === 'impact-guide';
  const backTarget =
    currentScreen === 'compare'
      ? 'map'
      : currentScreen === 'route'
        ? 'compare'
        : isImpactGuide
          ? store.previousScreen || 'map'
          : null;
  const staticBadge = currentScreen === 'profile';

  container.classList.toggle('top-bar--transparent', isMap);

  const backButtonHtml = backTarget
    ? `<button type="button" class="back-icon-button" data-action="navigate" data-target="${escapeHtml(
        backTarget
      )}" aria-label="Go back">‹</button>`
    : '';

  const infoButtonHtml =
    currentScreen !== 'active-trip'
      ? `
        <button
          type="button"
          class="info-icon-button${isImpactGuide ? ' is-active' : ''}"
          data-action="navigate"
          data-target="${isImpactGuide ? escapeHtml(store.previousScreen || 'map') : 'impact-guide'}"
          aria-label="About CO₂e emissions and Verdant"
          title="About CO₂e & Verdant"
        >
          i
        </button>
      `
      : '';

  const rightControlHtml =
    currentScreen === 'active-trip'
      ? `<span class="active-trip-badge" id="active-gps-badge">IN PROGRESS</span>`
      : `
        <div class="brand-header-right">
          ${infoButtonHtml}
          ${renderProfileBadge({ clickable: !staticBadge })}
        </div>
      `;

  container.innerHTML = `
    <div class="brand-header">
      <div class="brand-header-left">
        ${backButtonHtml}
        <span class="brand-wordmark">verdant</span>
      </div>
      ${rightControlHtml}
    </div>
  `;
}

export function renderPageHeader({ title, subtitle }) {
  return `
    <div class="page-header">
      <h1 class="page-title">${escapeHtml(title)}</h1>
      <p class="page-subtitle">${escapeHtml(subtitle)}</p>
    </div>
  `;
}

export function renderBottomNavigation(container, currentScreen) {
  const activeTab =
    currentScreen === 'rewards' || currentScreen === 'together' || currentScreen === 'profile'
      ? currentScreen
      : 'map';

  const incomingCount = store.serverState?.friendRequests?.incoming?.length || 0;

  const tabs = [
    { id: 'map', label: 'Map', icon: '/assets/icon-nav-map.svg' },
    { id: 'rewards', label: 'Rewards', icon: '/assets/icon-nav-rewards.svg' },
    { id: 'together', label: 'Together', icon: '/assets/icon-nav-together.svg', badge: incomingCount },
    { id: 'profile', label: 'Profile', icon: '/assets/icon-nav-profile.svg' }
  ];

  container.innerHTML = `
    <div class="bottom-navigation-tabs">
      ${tabs
        .map(
          (tab) => `
          <button
            type="button"
            class="nav-tab-button${tab.id === activeTab ? ' is-active' : ''}"
            data-action="navigate"
            data-target="${tab.id}"
          >
            <span class="nav-tab-icon-wrap">
              <img src="${tab.icon}" alt="" width="23" height="23" />
              ${
                tab.badge > 0
                  ? `<span class="nav-tab-badge" aria-label="${tab.badge} pending friend requests">${tab.badge}</span>`
                  : ''
              }
            </span>
            <span>${tab.label}</span>
          </button>
        `
        )
        .join('')}
    </div>
  `;
}
