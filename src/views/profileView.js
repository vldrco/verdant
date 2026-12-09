import { formatCo2 } from '../services/routing.js';
import { store } from '../state/store.js';
import { escapeHtml, renderActiveTripBanner, renderPageHeader } from '../components/chrome.js';

export function renderProfileView(container) {
  const { profile, weekly, lifetime, recentTrips = [] } = store.serverState;
  const needed = Math.max(0, profile.goalTargetPoints - profile.walletPoints);
  const progressPct = Math.min(100, (profile.walletPoints / profile.goalTargetPoints) * 100);
  const isUnlocked = profile.walletPoints >= profile.goalTargetPoints;

  const isLifetime = store.profileStatsScope === 'lifetime';
  const activeStats = isLifetime ? lifetime : weekly;

  const isGuest = profile.isGuest !== false && !profile.email;
  const deviceTag = profile.shortDeviceTag || 'LOCAL';
  const devicesCount = profile.linkedDevicesCount || 1;
  const devicesSuffix = devicesCount > 1 ? ` · ${devicesCount} devices` : '';
  const userHandle = profile.handle || '@guest';

  const identityMeta = isGuest
    ? `Device #${deviceTag} · Guest on this device`
    : `Synced online · ${profile.email}${devicesSuffix}`;

  container.innerHTML = `
    <section class="app-screen" aria-label="Profile">
      <div class="screen-scroll-body">
        ${renderActiveTripBanner()}

        ${renderPageHeader({
          title: 'Your progress, your pace.',
          subtitle: isGuest
            ? 'Tagged to this device automatically, no login needed.'
            : 'Synced online across your devices, no password needed.',
          staticBadge: true
        })}

        <div class="guest-identity-row">
          <div>
            <div class="guest-identity-name-row">
              <h2 class="guest-identity-name">${escapeHtml(profile.name)}</h2>
              <button
                type="button"
                class="profile-edit-pill"
                data-action="open-sheet"
                data-sheet="edit-name"
              >
                Edit
              </button>
            </div>
            <div class="profile-handle-row">
              <span class="profile-handle-text">${escapeHtml(userHandle)}</span>
              <button
                type="button"
                class="handle-copy-chip"
                data-action="copy-own-handle"
                data-handle="${escapeHtml(userHandle)}"
              >
                Copy handle
              </button>
            </div>
            <p class="guest-identity-meta">${escapeHtml(identityMeta)}</p>
          </div>
          <span class="private-profile-pill${!isGuest ? ' private-profile-pill--synced' : ''}">
            ${isGuest ? 'THIS DEVICE' : 'SYNCED'}
          </span>
        </div>

        <div class="weekly-stats-section">
          <div class="weekly-stats-header">
            <div class="stats-scope-toggle" role="tablist" aria-label="Stats timeframe">
              <button
                type="button"
                class="stats-scope-pill${!isLifetime ? ' is-active' : ''}"
                data-action="set-stats-scope"
                data-scope="week"
              >
                This week
              </button>
              <button
                type="button"
                class="stats-scope-pill${isLifetime ? ' is-active' : ''}"
                data-action="set-stats-scope"
                data-scope="lifetime"
              >
                All time
              </button>
            </div>
            <span class="weekly-date-range">${isLifetime ? 'LIFETIME' : escapeHtml(weekly.dateRange)}</span>
          </div>

          <div class="weekly-stats-grid">
            <div class="weekly-stat-card">
              <span class="weekly-stat-value">${activeStats.points}</span>
              <span class="weekly-stat-label">trip points</span>
            </div>
            <div class="weekly-stat-card">
              <span class="weekly-stat-value">${activeStats.savedKg}</span>
              <span class="weekly-stat-label">kg CO₂e saved</span>
            </div>
            <div class="weekly-stat-card">
              <span class="weekly-stat-value">${activeStats.tripsCount}</span>
              <span class="weekly-stat-label">trips tracked</span>
            </div>
          </div>

          <p class="weekly-stats-footnote">
            CO₂e saved versus driving the same journeys alone.
            <button
              type="button"
              class="inline-footnote-link"
              data-action="navigate"
              data-target="impact-guide"
            >
              What is CO₂e?
            </button>
          </p>
        </div>

        <button
          type="button"
          class="personal-goal-card"
          data-action="navigate"
          data-target="rewards"
        >
          <span class="section-kicker">YOUR PERSONAL GOAL</span>
          <h2 class="personal-goal-title">€5 toward your next adventure</h2>

          <div class="goal-progress-track">
            <div class="goal-progress-fill" style="width: ${progressPct}%"></div>
          </div>

          <div class="personal-goal-footer">
            ${
              isUnlocked
                ? `<span class="personal-goal-unlocked">Goal reached · View your reward</span>`
                : `
                  <div class="personal-goal-remaining">
                    <span class="personal-goal-number">${needed}</span>
                    <span class="personal-goal-text">points to your ${profile.goalTargetPoints}-point reward</span>
                  </div>
                `
            }
            <span class="personal-goal-chevron" aria-hidden="true">›</span>
          </div>
        </button>

        <div class="save-progress-card">
          <h2 class="save-progress-title">
            ${isGuest ? 'Save your progress online' : 'Synced across devices'}
          </h2>
          <p class="save-progress-copy">
            ${
              isGuest
                ? 'Your trips stay tied to this device automatically. Link an email anytime with no password to save online or restore an existing account.'
                : `Your trips, points, and vouchers are saved online under ${escapeHtml(profile.email)} (${devicesCount} ${devicesCount === 1 ? 'device' : 'devices'} connected).`
            }
          </p>
          <div class="save-progress-actions">
            ${
              isGuest
                ? `
                  <button
                    type="button"
                    class="save-email-button"
                    data-action="open-sheet"
                    data-sheet="link-email"
                  >
                    Link email
                  </button>
                  <span class="save-progress-note">Passwordless · Optional</span>
                `
                : `
                  <button
                    type="button"
                    class="save-email-button"
                    data-action="open-sheet"
                    data-sheet="settings-data"
                  >
                    Manage device
                  </button>
                  <button
                    type="button"
                    class="inline-muted-button"
                    data-action="open-sheet"
                    data-sheet="link-email"
                  >
                    Switch email
                  </button>
                `
            }
          </div>
        </div>

        <div class="activity-history-section">
          <div class="weekly-stats-header">
            <h2 class="section-heading">Recent trips</h2>
            ${
              recentTrips.length > 0
                ? `<button type="button" class="inline-muted-button" data-action="open-sheet" data-sheet="full-history">View all (${recentTrips.length})</button>`
                : ''
            }
          </div>

          ${
            recentTrips.length === 0
              ? `
                <div class="empty-state-card" style="margin-top: 12px;">
                  <p class="empty-state-title">No journeys logged yet</p>
                  <p class="empty-state-copy">
                    You have ${profile.walletPoints} starter points ready in your wallet. Plan your first low-carbon trip from the Map to start building your week.
                  </p>
                </div>
              `
              : `
                <ul class="activity-history-list">
                  ${recentTrips
                    .slice(0, 5)
                    .map(
                      (trip) => `
                        <li>
                          <button
                            type="button"
                            class="activity-history-row activity-history-row--interactive"
                            data-action="open-trip-detail"
                            data-trip-id="${trip.id}"
                          >
                            <div class="activity-history-main">
                              <div class="activity-history-title">
                                ${escapeHtml(trip.origin_name)} → ${escapeHtml(trip.destination_name)}
                              </div>
                              <div class="activity-history-meta">
                                ${escapeHtml(trip.mode.toUpperCase())} · ${trip.distance_km} km · ${escapeHtml(formatCo2(trip.co2_saved_kg))} saved
                              </div>
                            </div>
                            <div class="activity-history-right">
                              <span class="activity-history-delta activity-history-delta--positive">
                                +${trip.points_earned} pts
                              </span>
                              <span class="activity-history-chevron" aria-hidden="true">›</span>
                            </div>
                          </button>
                        </li>
                      `
                    )
                    .join('')}
                </ul>
              `
          }
        </div>

        <div class="profile-utility-row">
          <button type="button" class="inline-muted-button" data-action="start-app-tour">
            App tour
          </button>
          <button type="button" class="inline-muted-button" data-action="open-sheet" data-sheet="settings-data">
            Device &amp; account
          </button>
        </div>
      </div>
    </section>
  `;
}
