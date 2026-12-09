import { store } from '../state/store.js';
import { escapeHtml, renderActiveTripBanner, renderPageHeader } from '../components/chrome.js';

export function renderRewardsView(container) {
  const { profile, ledger = [], redemptions = [], rewardCatalog = [] } = store.serverState;
  const walletPoints = profile.walletPoints;

  const featuredReward =
    rewardCatalog.find((r) => r.featured) || {
      id: 'rail-credit-5',
      title: '€5 travel credit',
      description: 'Toward a future rail ticket with a participating travel partner.',
      pointsCost: profile.goalTargetPoints || 500
    };

  const secondaryRewards = rewardCatalog.filter((r) => r.id !== featuredReward.id);

  const needed = Math.max(0, featuredReward.pointsCost - walletPoints);
  const progressPct = Math.min(100, (walletPoints / featuredReward.pointsCost) * 100);
  const isFeaturedUnlocked = walletPoints >= featuredReward.pointsCost;

  container.innerHTML = `
    <section class="app-screen" aria-label="Rewards">
      <div class="screen-scroll-body">
        ${renderActiveTripBanner()}

        ${renderPageHeader({
          title: 'Good choices pay off.',
          subtitle: 'Turn your points into a personal goal.'
        })}

        <div>
          <p class="section-kicker">YOUR POINTS WALLET</p>
          <div class="wallet-balance-row">
            <span class="wallet-hero-points">${walletPoints}</span>
            <span class="wallet-balance-unit">available points</span>
          </div>
        </div>

        <div class="reward-offer-card">
          <span class="reward-cost-badge">${featuredReward.pointsCost} POINTS</span>
          <h2 class="reward-offer-title">${escapeHtml(featuredReward.title)}</h2>
          <p class="reward-offer-description">${escapeHtml(featuredReward.description)}</p>

          <div class="goal-progress-track">
            <div class="goal-progress-fill" style="width: ${progressPct}%"></div>
          </div>

          ${
            isFeaturedUnlocked
              ? `
                <p class="reward-goal-unlocked-text">Goal reached. Ready to redeem.</p>
                <button
                  type="button"
                  class="primary-action-button reward-action-button"
                  data-action="open-reward-sheet"
                  data-reward-id="${escapeHtml(featuredReward.id)}"
                >
                  Redeem ${escapeHtml(featuredReward.title)}
                </button>
              `
              : `
                <div class="reward-goal-status">
                  <span class="reward-goal-remaining-number">${needed}</span>
                  <span class="reward-goal-remaining-text">points to your next reward</span>
                </div>
                <button
                  type="button"
                  class="secondary-action-button reward-action-button"
                  data-action="navigate"
                  data-target="map"
                >
                  Keep planning
                </button>
              `
          }
        </div>

        ${
          secondaryRewards.length > 0
            ? `
              <div class="activity-history-section">
                <h2 class="section-heading">More rewards</h2>
                <div class="reward-catalog-grid">
                  ${secondaryRewards
                    .map((reward) => {
                      const canRedeem = walletPoints >= reward.pointsCost;
                      const remaining = Math.max(0, reward.pointsCost - walletPoints);
                      return `
                        <div class="reward-catalog-card">
                          <div class="reward-catalog-top">
                            <span class="reward-cost-badge">${reward.pointsCost} POINTS</span>
                            <span class="reward-catalog-status">${
                              canRedeem ? 'Ready' : `${remaining} pts left`
                            }</span>
                          </div>
                          <h3 class="reward-catalog-title">${escapeHtml(reward.title)}</h3>
                          <p class="reward-catalog-desc">${escapeHtml(reward.description)}</p>
                          ${
                            canRedeem
                              ? `
                                <button
                                  type="button"
                                  class="primary-action-button reward-catalog-cta"
                                  data-action="open-reward-sheet"
                                  data-reward-id="${escapeHtml(reward.id)}"
                                >
                                  Redeem (${reward.pointsCost} pts)
                                </button>
                              `
                              : `
                                <button
                                  type="button"
                                  class="secondary-action-button reward-catalog-cta"
                                  data-action="navigate"
                                  data-target="map"
                                >
                                  Earn ${remaining} more pts
                                </button>
                              `
                          }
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
          redemptions.length > 0
            ? `
              <div class="activity-history-section">
                <h2 class="section-heading">Your vouchers</h2>
                <ul class="activity-history-list">
                  ${redemptions
                    .map((item) => {
                      const isUsed = item.status === 'used';
                      return `
                        <li>
                          <button
                            type="button"
                            class="activity-history-row activity-history-row--interactive"
                            data-action="open-voucher-pass"
                            data-voucher-id="${item.id}"
                          >
                            <div class="activity-history-main">
                              <div class="activity-history-title">${escapeHtml(item.reward_title)}</div>
                              <div class="voucher-meta-row">
                                <span class="voucher-pill${isUsed ? ' voucher-pill--used' : ''}">${escapeHtml(
                                  item.voucher_code
                                )}</span>
                                <span class="voucher-status-tag">${isUsed ? 'USED' : 'ACTIVE PASS'}</span>
                              </div>
                            </div>
                            <span class="activity-history-chevron" aria-hidden="true">›</span>
                          </button>
                        </li>
                      `;
                    })
                    .join('')}
                </ul>
              </div>
            `
            : ''
        }

        <div class="activity-history-section">
          <div class="weekly-stats-header">
            <h2 class="section-heading">Points activity</h2>
            ${
              ledger.length > 6
                ? `<button type="button" class="inline-muted-button" data-action="open-sheet" data-sheet="full-ledger">View all (${ledger.length})</button>`
                : ''
            }
          </div>
          <ul class="activity-history-list">
            ${ledger
              .slice(0, 6)
              .map((entry) => {
                const isPositive = entry.delta >= 0;
                const sign = isPositive ? '+' : '';
                return `
                  <li class="activity-history-row">
                    <div>
                      <div class="activity-history-title">${escapeHtml(entry.description)}</div>
                      <div class="activity-history-meta">Balance: ${entry.balance_after} pts</div>
                    </div>
                    <span class="activity-history-delta ${
                      isPositive ? 'activity-history-delta--positive' : 'activity-history-delta--negative'
                    }">
                      ${sign}${entry.delta} pts
                    </span>
                  </li>
                `;
              })
              .join('')}
          </ul>
        </div>
      </div>
    </section>
  `;
}
