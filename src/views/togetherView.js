import { store } from '../state/store.js';
import { escapeHtml, renderActiveTripBanner, renderPageHeader } from '../components/chrome.js';

export function renderTogetherView(container) {
  const {
    profile,
    weekly,
    challenges = [],
    friends = [],
    friendRequests = { incoming: [], outgoing: [] }
  } = store.serverState;

  const incoming = friendRequests.incoming || [];
  const outgoing = friendRequests.outgoing || [];

  const featuredChallenge =
    challenges.find((c) => c.isFeatured) ||
    challenges[0] || {
      id: 'car-free-streak',
      title: 'Car-free streak',
      subtitle: 'Complete 3 low-carbon trips this week.',
      qualifyingLabel: 'Walk, bike, metro or rail',
      unitLabel: 'green trips',
      targetTrips: 3,
      bonusPoints: 50,
      joined: false,
      userTrips: 0,
      completed: false,
      participantsCount: 0,
      totalTrips: 0,
      friendsJoined: []
    };

  const secondaryChallenges = challenges.filter((c) => c.id !== featuredChallenge.id);
  const featuredPct = Math.min(
    100,
    Math.round((featuredChallenge.userTrips / Math.max(1, featuredChallenge.targetTrips)) * 100)
  );
  const featuredFriendsCount = (featuredChallenge.friendsJoined || []).length;

  const userHandle = profile.handle || '@guest';
  const selfName = profile.name === 'Guest' ? 'You (Guest)' : `${profile.name} (You)`;

  const leaderboard = [
    ...friends.map((f) => ({ ...f, isSelf: false })),
    {
      id: 'self',
      name: selfName,
      handle: userHandle,
      points: weekly.points,
      isSelf: true
    }
  ].sort((a, b) => b.points - a.points);

  const featuredMetaSummary =
    featuredChallenge.participantsCount > 0
      ? `${featuredChallenge.totalTrips} ${featuredChallenge.unitLabel} · ${featuredChallenge.participantsCount} ${
          featuredChallenge.participantsCount === 1 ? 'person' : 'people'
        } joined${featuredFriendsCount > 0 ? ` (${featuredFriendsCount} in circle)` : ''}`
      : `0 ${featuredChallenge.unitLabel} logged so far · Be the first to join`;

  container.innerHTML = `
    <section class="app-screen" aria-label="Together">
      <div class="screen-scroll-body">
        ${renderActiveTripBanner()}

        ${renderPageHeader({
          title: 'Better, together.',
          subtitle: 'Real weekly challenges & your Lisbon circle.'
        })}

        <div class="shared-challenge-card">
          <div class="shared-challenge-top-row">
            <span class="shared-challenge-kicker">WEEKLY CHALLENGE · ${escapeHtml(weekly.dateRange)}</span>
            <span class="shared-challenge-bonus-pill">
              ${
                featuredChallenge.completed
                  ? `DONE · +${featuredChallenge.bonusPoints} PTS`
                  : `+${featuredChallenge.bonusPoints} PTS`
              }
            </span>
          </div>

          <button
            type="button"
            class="shared-challenge-title-button"
            data-action="open-challenge-detail"
            data-challenge-id="${escapeHtml(featuredChallenge.id)}"
          >
            <h2 class="shared-challenge-title">${escapeHtml(featuredChallenge.title)}</h2>
            <p class="shared-challenge-subtitle">${escapeHtml(featuredChallenge.subtitle)}</p>
          </button>

          <div class="shared-challenge-progress-block">
            <div class="shared-challenge-progress-labels">
              <span>${featuredChallenge.joined ? 'Your progress' : 'Weekly goal'}</span>
              <strong>${featuredChallenge.userTrips} / ${featuredChallenge.targetTrips} ${escapeHtml(featuredChallenge.unitLabel)}</strong>
            </div>
            <div class="shared-challenge-progress-track">
              <div class="shared-challenge-progress-fill" style="width: ${featuredPct}%"></div>
            </div>
          </div>

          <div class="shared-challenge-counter-pill">
            <span class="shared-challenge-counter-text">${escapeHtml(featuredMetaSummary)}</span>
          </div>

          ${
            featuredChallenge.joined
              ? `
                <div class="challenge-joined-controls">
                  <button
                    type="button"
                    class="challenge-joined-label challenge-joined-label--link"
                    data-action="open-challenge-detail"
                    data-challenge-id="${escapeHtml(featuredChallenge.id)}"
                  >
                    ${
                      featuredChallenge.completed
                        ? 'Completed this week · View details ›'
                        : `Joined · ${featuredChallenge.userTrips}/${featuredChallenge.targetTrips} logged · Details ›`
                    }
                  </button>
                  <button
                    type="button"
                    class="challenge-leave-button"
                    data-action="toggle-challenge"
                    data-challenge-id="${escapeHtml(featuredChallenge.id)}"
                    data-joined="false"
                  >
                    Leave
                  </button>
                </div>
              `
              : `
                <div class="challenge-unjoined-controls">
                  <button
                    type="button"
                    class="challenge-join-button"
                    data-action="toggle-challenge"
                    data-challenge-id="${escapeHtml(featuredChallenge.id)}"
                    data-joined="true"
                  >
                    Join challenge
                  </button>
                  <button
                    type="button"
                    class="challenge-not-now-button"
                    data-action="open-challenge-detail"
                    data-challenge-id="${escapeHtml(featuredChallenge.id)}"
                  >
                    Details
                  </button>
                </div>
              `
          }
        </div>

        ${
          secondaryChallenges.length > 0
            ? `
              <div class="secondary-challenges-section">
                <h2 class="section-heading">More weekly challenges</h2>
                <div class="secondary-challenges-list">
                  ${secondaryChallenges
                    .map((item) => {
                      const pct = Math.min(
                        100,
                        Math.round((item.userTrips / Math.max(1, item.targetTrips)) * 100)
                      );
                      const friendsCnt = (item.friendsJoined || []).length;
                      return `
                        <div class="secondary-challenge-card">
                          <button
                            type="button"
                            class="secondary-challenge-info"
                            data-action="open-challenge-detail"
                            data-challenge-id="${escapeHtml(item.id)}"
                          >
                            <div class="secondary-challenge-head">
                              <h3 class="secondary-challenge-title">${escapeHtml(item.title)}</h3>
                              <span class="secondary-challenge-bonus">+${item.bonusPoints} pts</span>
                            </div>
                            <p class="secondary-challenge-subtitle">${escapeHtml(item.subtitle)}</p>
                            <div class="secondary-challenge-progress-row">
                              <div class="mini-progress-track">
                                <div class="mini-progress-fill" style="width: ${pct}%"></div>
                              </div>
                              <span class="secondary-challenge-count">${item.userTrips}/${item.targetTrips}</span>
                            </div>
                            <p class="secondary-challenge-meta">
                              ${item.participantsCount} joined · ${item.totalTrips} ${escapeHtml(item.unitLabel)}${
                                friendsCnt > 0 ? ` · ${friendsCnt} ${friendsCnt === 1 ? 'friend' : 'friends'}` : ''
                              }
                            </p>
                          </button>
                          <button
                            type="button"
                            class="secondary-challenge-toggle${item.joined ? ' is-joined' : ''}"
                            data-action="toggle-challenge"
                            data-challenge-id="${escapeHtml(item.id)}"
                            data-joined="${item.joined ? 'false' : 'true'}"
                          >
                            ${item.completed ? 'Done ✓' : item.joined ? 'Joined' : 'Join'}
                          </button>
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              </div>
            `
            : ''
        }

        ${
          incoming.length > 0
            ? `
              <div class="friend-requests-section">
                <div class="weekly-stats-header">
                  <h2 class="section-heading">Friend requests</h2>
                  <span class="requests-count-pill">${incoming.length} pending</span>
                </div>
                <ul class="friend-requests-list">
                  ${incoming
                    .map(
                      (req) => `
                        <li class="friend-request-card">
                          <div class="friend-request-info">
                            <p class="friend-request-name">${escapeHtml(req.name)}</p>
                            <p class="friend-request-meta">${escapeHtml(req.handle)} · ${req.weeklyPoints} pts this week</p>
                          </div>
                          <div class="friend-request-actions">
                            <button
                              type="button"
                              class="request-accept-button"
                              data-action="accept-friend-request"
                              data-request-id="${req.id}"
                            >
                              Accept
                            </button>
                            <button
                              type="button"
                              class="request-decline-button"
                              data-action="decline-friend-request"
                              data-request-id="${req.id}"
                              aria-label="Decline ${escapeHtml(req.name)}"
                            >
                              ×
                            </button>
                          </div>
                        </li>
                      `
                    )
                    .join('')}
                </ul>
              </div>
            `
            : ''
        }

        <div class="friends-leaderboard-section">
          <div class="weekly-stats-header">
            <h2 class="section-heading">Your circle this week</h2>
            <button
              type="button"
              class="profile-edit-pill"
              data-action="open-sheet"
              data-sheet="add-friend"
            >
              + Find friend
            </button>
          </div>
          <p class="friends-subtitle">${escapeHtml(weekly.dateRange)} · Ranked by live weekly points</p>

          <div class="together-handle-strip">
            <span class="together-handle-label">Your handle: <strong>${escapeHtml(userHandle)}</strong></span>
            <button
              type="button"
              class="handle-copy-chip"
              data-action="copy-own-handle"
              data-handle="${escapeHtml(userHandle)}"
            >
              Copy
            </button>
          </div>

          <ul class="friends-leaderboard-list">
            ${leaderboard
              .map(
                (entry, idx) => `
                  <li class="friend-row${entry.isSelf ? ' friend-row--self' : ''}">
                    <span class="friend-name">
                      ${idx + 1}. ${escapeHtml(entry.name)}
                      ${entry.handle ? `<span class="friend-handle">${escapeHtml(entry.handle)}</span>` : ''}
                    </span>
                    <div class="friend-row-right">
                      <span class="friend-points">${entry.points} pts</span>
                      ${
                        !entry.isSelf
                          ? `<button type="button" class="friend-remove-button" data-action="remove-friend" data-friend-id="${entry.id}" aria-label="Remove ${escapeHtml(entry.name)}">×</button>`
                          : ''
                      }
                    </div>
                  </li>
                `
              )
              .join('')}
          </ul>

          ${
            friends.length === 0
              ? `
                <div class="empty-state-card" style="margin-top: 12px;">
                  <p class="empty-state-title">No friends in your circle yet</p>
                  <p class="empty-state-copy">
                    Share <strong>${escapeHtml(userHandle)}</strong> with a friend, or search their unique handle to send a friend request.
                  </p>
                </div>
              `
              : ''
          }

          ${
            outgoing.length > 0
              ? `
                <div class="outgoing-requests-block">
                  <p class="picker-mini-label">SENT REQUESTS (${outgoing.length})</p>
                  <ul class="outgoing-requests-list">
                    ${outgoing
                      .map(
                        (req) => `
                          <li class="outgoing-request-row">
                            <span class="outgoing-request-name">
                              ${escapeHtml(req.name)} <span class="friend-handle">${escapeHtml(req.handle)}</span>
                            </span>
                            <div class="friend-row-right">
                              <span class="outgoing-status-tag">Pending</span>
                              <button
                                type="button"
                                class="inline-muted-button"
                                data-action="decline-friend-request"
                                data-request-id="${req.id}"
                              >
                                Cancel
                              </button>
                            </div>
                          </li>
                        `
                      )
                      .join('')}
                  </ul>
                </div>
              `
              : ''
          }
        </div>

        <div class="together-privacy-section">
          <h2 class="privacy-heading">You choose how social to be.</h2>
          <p class="privacy-copy">Friendships require mutual approval, and you can hide your handle from search anytime in Device &amp; account.</p>
        </div>
      </div>
    </section>
  `;
}
