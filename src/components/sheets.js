import {
  LISBON_PLACES,
  buildCustomPlace,
  getAllTransitStationPlaces,
  getPlaceById,
  searchLocalPlaces
} from '../data/lisbon.js';
import { api } from '../services/api.js';
import {
  buildTransitCheckInTrip,
  computeRouteDistanceKm,
  formatCo2,
  formatCurrency,
  formatDuration
} from '../services/routing.js';
import { store } from '../state/store.js';
import { escapeHtml } from './chrome.js';
import { renderVoucherQrSvg } from './qrCode.js';

let geocodeDebounceTimer = null;
let handleCheckDebounceTimer = null;
let friendLookupDebounceTimer = null;

function slugifyNameToHandle(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
}

function wireHandleAvailabilityCheck(handleInput, statusEl, nameInput = null) {
  if (!handleInput || !statusEl) return;

  let userTouchedHandle = false;

  const scheduleCheck = (rawValue) => {
    if (handleCheckDebounceTimer) clearTimeout(handleCheckDebounceTimer);
    const cleaned = String(rawValue || '').trim().replace(/^@+/, '').toLowerCase();
    if (!cleaned) {
      statusEl.textContent = 'Optional, or keep your auto-assigned handle.';
      statusEl.className = 'handle-availability-status';
      return;
    }
    if (cleaned.length < 3 || cleaned.length > 20 || !/^[a-z0-9_]+$/.test(cleaned)) {
      statusEl.textContent = 'Use 3–20 lowercase letters, numbers, or underscores.';
      statusEl.className = 'handle-availability-status is-error';
      return;
    }

    statusEl.textContent = `Checking @${cleaned}…`;
    statusEl.className = 'handle-availability-status';

    handleCheckDebounceTimer = setTimeout(async () => {
      try {
        const res = await api.checkHandleAvailability(cleaned);
        if (handleInput.value.trim().replace(/^@+/, '').toLowerCase() !== cleaned) return;
        if (res.valid && res.available) {
          statusEl.textContent = `@${res.normalized} is available`;
          statusEl.className = 'handle-availability-status is-available';
        } else {
          statusEl.textContent = res.reason || `@${cleaned} is already taken.`;
          statusEl.className = 'handle-availability-status is-error';
        }
      } catch {
        statusEl.textContent = '';
      }
    }, 220);
  };

  handleInput.addEventListener('input', () => {
    userTouchedHandle = true;
    scheduleCheck(handleInput.value);
  });

  if (nameInput) {
    nameInput.addEventListener('input', () => {
      if (userTouchedHandle) return;
      const suggestion = slugifyNameToHandle(nameInput.value);
      handleInput.value = suggestion;
      scheduleCheck(suggestion);
    });
  }
}

function renderFriendLookupResultHtml() {
  if (store.friendLookupLoading) {
    return `<p class="sheet-search-status">Searching for handle…</p>`;
  }

  const query = store.friendLookupQuery.trim().replace(/^@+/, '').toLowerCase();
  const result = store.friendLookupResult;

  if (!query || !result) {
    return `
      <div class="friend-lookup-hint">
        <p>Enter a friend’s unique <strong>@handle</strong> to send them a friend request. Once they approve it, you’ll both appear in each other’s weekly circle.</p>
      </div>
    `;
  }

  if (!result.found) {
    return `
      <div class="friend-lookup-empty">
        <p class="friend-lookup-empty-title">No user found for @${escapeHtml(query)}</p>
        <p class="friend-lookup-empty-meta">
          ${escapeHtml(result.reason || 'Double-check the spelling or confirm their handle is discoverable.')}
        </p>
      </div>
    `;
  }

  const { user, relationship, friendshipId } = result;
  let actionControl = '';

  if (relationship === 'self') {
    actionControl = `<span class="lookup-status-pill">Your handle</span>`;
  } else if (relationship === 'friends') {
    actionControl = `<span class="lookup-status-pill lookup-status-pill--accepted">In your circle</span>`;
  } else if (relationship === 'outgoing_pending') {
    actionControl = `
      <div class="lookup-pending-actions">
        <span class="lookup-status-pill">Request sent</span>
        <button
          type="button"
          class="inline-muted-button"
          data-action="decline-friend-request"
          data-request-id="${friendshipId}"
        >
          Cancel
        </button>
      </div>
    `;
  } else if (relationship === 'incoming_pending') {
    actionControl = `
      <button
        type="button"
        class="primary-action-button lookup-action-button"
        data-action="accept-friend-request"
        data-request-id="${friendshipId}"
      >
        Accept request
      </button>
    `;
  } else {
    actionControl = `
      <button
        type="button"
        class="primary-action-button lookup-action-button"
        data-action="send-friend-request"
        data-handle="${escapeHtml(user.handle)}"
      >
        Send friend request
      </button>
    `;
  }

  return `
    <div class="friend-lookup-card">
      <div class="friend-lookup-identity">
        <p class="friend-lookup-name">${escapeHtml(user.name)}</p>
        <p class="friend-lookup-meta">${escapeHtml(user.handle)} · ${user.weeklyPoints} pts this week</p>
      </div>
      ${actionControl}
    </div>
  `;
}

export function openSheet(sheetRoot, sheetId) {
  sheetRoot.dataset.activeSheet = sheetId;
  sheetRoot.classList.remove('is-hidden');
  sheetRoot.setAttribute('aria-hidden', 'false');
  renderSheetContent(sheetRoot, sheetId);
}

export function closeSheet(sheetRoot) {
  if (geocodeDebounceTimer) {
    clearTimeout(geocodeDebounceTimer);
    geocodeDebounceTimer = null;
  }
  if (handleCheckDebounceTimer) {
    clearTimeout(handleCheckDebounceTimer);
    handleCheckDebounceTimer = null;
  }
  if (friendLookupDebounceTimer) {
    clearTimeout(friendLookupDebounceTimer);
    friendLookupDebounceTimer = null;
  }
  sheetRoot.classList.add('is-hidden');
  sheetRoot.setAttribute('aria-hidden', 'true');
  sheetRoot.innerHTML = '';
  delete sheetRoot.dataset.activeSheet;
}

function renderPlaceResultCard(origin, place, activeField) {
  const isOriginMode = activeField === 'origin';
  const isSelected =
    activeField === 'destination'
      ? place.id === store.destinationId
      : isOriginMode
        ? place.id === store.originId
        : false;
  const distKm = origin && place.id !== origin.id ? computeRouteDistanceKm(origin, place) : null;
  const dotsHtml =
    Array.isArray(place.lineColors) && place.lineColors.length > 0
      ? `<span class="place-result-dots">${place.lineColors
          .map((c) => `<span class="place-result-dot" style="background:${escapeHtml(c)}"></span>`)
          .join('')}</span>`
      : '';
  const metaParts = [place.area];
  if (distKm !== null && !isOriginMode && activeField !== 'save-home' && activeField !== 'save-work') {
    metaParts.push(`${distKm} km from ${origin.name}`);
  }

  return `
    <button
      type="button"
      class="destination-option-card${isSelected ? ' is-selected' : ''}"
      data-action="pick-search-place"
      data-place-id="${escapeHtml(place.id)}"
    >
      <span class="destination-option-title-row">
        ${dotsHtml}
        <span class="destination-option-title">${escapeHtml(place.name)}</span>
      </span>
      <span class="destination-option-meta">${escapeHtml(metaParts.filter(Boolean).join(' · '))}</span>
    </button>
  `;
}

function renderDestinationOptionsList(origin, activeField, query, remoteResults, isSearchingRemote = false) {
  const trimmed = String(query || '').trim();
  const excludeId =
    activeField === 'destination' ? store.originId : activeField === 'origin' ? store.destinationId : null;
  const localMatches = searchLocalPlaces(trimmed, store.customPlaces, excludeId);

  const merged = trimmed
    ? [
        ...remoteResults.filter((geo) => geo.id !== excludeId),
        ...localMatches.filter(
          (loc) =>
            !remoteResults.some(
              (geo) => geo.id === loc.id || geo.name.toLowerCase() === loc.name.toLowerCase()
            )
        )
      ]
    : localMatches;

  const statusLine = isSearchingRemote
    ? `<p class="sheet-search-status">Searching streets, postal codes &amp; stations…</p>`
    : '';

  const gpsButton =
    activeField === 'origin'
      ? `
        <button type="button" class="planner-gps-row" data-action="use-live-origin">
          <span class="planner-gps-dot" aria-hidden="true"></span>
          <span>
            <span class="planner-gps-title">Use my live location</span>
            <span class="planner-gps-meta">Set current GPS street as starting point</span>
          </span>
        </button>
      `
      : '';

  // When query is empty in destination/origin mode, show Recent places first
  const recents =
    !trimmed && (activeField === 'destination' || activeField === 'origin')
      ? (store.recentPlaces || []).filter((p) => p && p.id !== excludeId)
      : [];

  const recentsHtml =
    recents.length > 0
      ? `
        <p class="picker-mini-label" style="margin-top: 2px;">RECENT</p>
        ${recents.map((place) => renderPlaceResultCard(origin, place, activeField)).join('')}
        <p class="picker-mini-label" style="margin-top: 6px;">POPULAR IN LISBON</p>
      `
      : '';

  const filteredMerged =
    recents.length > 0 ? merged.filter((m) => !recents.some((r) => r.id === m.id)) : merged;

  if (filteredMerged.length === 0 && recents.length === 0) {
    return `${gpsButton}${statusLine}<p class="sheet-subtitle">No matching places found. Try a street &amp; number (e.g. Rua Espirito Santo 19), postal code (e.g. 2745-761), or station.</p>`;
  }

  return `${gpsButton}${statusLine}${recentsHtml}${filteredMerged
    .map((place) => renderPlaceResultCard(origin, place, activeField))
    .join('')}`;
}

function renderSavedShortcutChip(slot, label) {
  const saved = store.savedPlaces?.[slot];
  if (saved) {
    return `
      <div class="saved-place-chip-wrap">
        <button
          type="button"
          class="saved-place-chip is-set"
          data-action="pick-saved-place"
          data-slot="${slot}"
        >
          <span class="saved-place-chip-label">${label}</span>
          <span class="saved-place-chip-sub">${escapeHtml(saved.name)}</span>
        </button>
        <button
          type="button"
          class="saved-place-edit-btn"
          data-action="edit-saved-place"
          data-slot="${slot}"
          aria-label="Edit ${label}"
        >
          Edit
        </button>
      </div>
    `;
  }
  return `
    <button
      type="button"
      class="saved-place-chip"
      data-action="edit-saved-place"
      data-slot="${slot}"
    >
      <span class="saved-place-chip-label">+ Set ${label}</span>
      <span class="saved-place-chip-sub">Street or postal code</span>
    </button>
  `;
}

function renderStationSelectOptions(selectedId, excludeId = null) {
  const allStations = getAllTransitStationPlaces().filter((st) => st.id !== excludeId);
  const metroStations = allStations.filter((st) => st.agency === 'metro');
  const cpStations = allStations.filter((st) => st.agency === 'cp');
  const renderOpt = (st) => `
    <option value="${escapeHtml(st.id)}" ${st.id === selectedId ? 'selected' : ''}>
      ${escapeHtml(st.name)} (${escapeHtml(st.metroLine)})
    </option>
  `;
  return `
    <optgroup label="Lisbon Metro (${metroStations.length})">
      ${metroStations.map(renderOpt).join('')}
    </optgroup>
    <optgroup label="CP Urbanos Rail (${cpStations.length})">
      ${cpStations.map(renderOpt).join('')}
    </optgroup>
  `;
}

export function renderSheetContent(sheetRoot, sheetId) {
  // -------------------------------------------------------------------------
  // 1. First-Run Welcome Onboarding Sheet (Name + Unique @handle)
  // -------------------------------------------------------------------------
  if (sheetId === 'welcome') {
    const profile = store.serverState?.profile;
    const starterPts = profile?.walletPoints ?? 50;
    const assignedHandle = profile?.handle || '@guest';

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="welcome-sheet-title">
        <span class="reward-cost-badge">+${starterPts} STARTER POINTS</span>
        <h2 class="sheet-title" id="welcome-sheet-title" style="margin-top: 12px;">Welcome to Verdant.</h2>
        <p class="sheet-subtitle">
          Compare walking, cycling, transit, and driving across Lisbon, and claim a unique handle so friends can find you.
        </p>

        <label class="email-field-label" for="welcome-name-input">DISPLAY NAME (OPTIONAL)</label>
        <input
          id="welcome-name-input"
          type="text"
          maxlength="32"
          class="email-field-input"
          placeholder="e.g. Inês"
          autocomplete="given-name"
        />

        <label class="email-field-label" for="welcome-handle-input">UNIQUE HANDLE (OPTIONAL)</label>
        <div class="handle-input-wrap">
          <span class="handle-input-prefix" aria-hidden="true">@</span>
          <input
            id="welcome-handle-input"
            type="text"
            maxlength="20"
            class="handle-input-field"
            placeholder="${escapeHtml((profile?.rawHandle || 'ines_lx'))}"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
          />
        </div>
        <p id="welcome-handle-status" class="handle-availability-status">
          Leave blank to keep ${escapeHtml(assignedHandle)} (you can change it anytime).
        </p>

        <div class="sheet-helper-copy">
          <p>No login wall required. Your ${starterPts} welcome points are ready in your wallet.</p>
        </div>

        <button type="button" class="primary-action-button sheet-primary-button" data-action="complete-onboarding">
          Next: Quick app tour
        </button>
        <button type="button" class="secondary-action-button sheet-secondary-button" data-action="skip-onboarding">
          Continue as Guest
        </button>
      </div>
    `;

    wireHandleAvailabilityCheck(
      document.getElementById('welcome-handle-input'),
      document.getElementById('welcome-handle-status'),
      document.getElementById('welcome-name-input')
    );
    return;
  }

  // -------------------------------------------------------------------------
  // 2. Dual Searchable Trip Planner (From / To, Postal Codes, Streets, 104 Stations, Home/Work)
  // -------------------------------------------------------------------------
  if (sheetId === 'destination-search') {
    const origin = getPlaceById(store.originId, store.customPlaces);
    const destination = getPlaceById(store.destinationId, store.customPlaces);
    const activeField = store.activeSearchField || 'destination';
    const isSavingShortcut = activeField === 'save-home' || activeField === 'save-work';
    const saveSlotLabel = activeField === 'save-home' ? 'Home' : 'Work';

    const activeQuery =
      activeField === 'origin' ? store.originSearchQuery : store.destinationSearchQuery;

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="destination-sheet-title">
        <div class="sheet-header-row">
          <div>
            <h2 class="sheet-title" id="destination-sheet-title">
              ${isSavingShortcut ? `Set ${saveSlotLabel} address` : 'Plan a trip'}
            </h2>
            ${
              isSavingShortcut
                ? `<p class="sheet-subtitle">Search any street, house number, or postal code.</p>`
                : ''
            }
          </div>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>

        ${
          isSavingShortcut
            ? `
              <div class="planner-input-row is-active" style="margin-top: 12px;">
                <span class="picker-mini-label">${saveSlotLabel.toUpperCase()}</span>
                <input
                  type="search"
                  id="destination-search-input"
                  class="planner-field-input"
                  placeholder="Street &amp; number or postal code (e.g. 2745-761)"
                  value="${escapeHtml(store.destinationSearchQuery)}"
                  autocomplete="off"
                />
              </div>
              <button type="button" class="inline-muted-button" data-action="cancel-saved-place-edit" style="margin-top: 8px;">
                ‹ Back to trip planner
              </button>
            `
            : `
              <div class="planner-dual-stack">
                <div class="planner-dual-fields">
                  <div class="planner-input-row${activeField === 'origin' ? ' is-active' : ''}">
                    <span class="picker-mini-label">FROM</span>
                    <input
                      type="text"
                      id="origin-search-input"
                      class="planner-field-input"
                      placeholder="${escapeHtml(origin.name)}"
                      value="${escapeHtml(activeField === 'origin' ? store.originSearchQuery : origin.name)}"
                      autocomplete="off"
                    />
                    ${
                      activeField === 'origin' && store.originSearchQuery
                        ? `<button type="button" class="planner-clear-btn" data-action="clear-search-field" data-field="origin" aria-label="Clear origin">×</button>`
                        : ''
                    }
                  </div>
                  <div class="planner-input-row${activeField === 'destination' ? ' is-active' : ''}">
                    <span class="picker-mini-label">TO</span>
                    <input
                      type="text"
                      id="destination-search-input"
                      class="planner-field-input"
                      placeholder="Street, postal code (2745-761), or station…"
                      value="${escapeHtml(store.destinationSearchQuery)}"
                      autocomplete="off"
                    />
                    ${
                      store.destinationSearchQuery
                        ? `<button type="button" class="planner-clear-btn" data-action="clear-search-field" data-field="destination" aria-label="Clear destination">×</button>`
                        : ''
                    }
                  </div>
                </div>
                <button
                  type="button"
                  class="swap-route-button"
                  data-action="swap-origin-dest"
                  aria-label="Swap origin and destination"
                >
                  ⇅
                </button>
              </div>

              <div class="saved-places-row">
                ${renderSavedShortcutChip('home', 'Home')}
                ${renderSavedShortcutChip('work', 'Work')}
              </div>
            `
        }

        <div class="destination-options-list" id="destination-options-list">
          ${renderDestinationOptionsList(origin, activeField, activeQuery, store.geocodeResults, false)}
        </div>

        ${
          !isSavingShortcut
            ? `
              <button
                type="button"
                class="primary-action-button sheet-primary-button"
                data-action="confirm-destination"
              >
                Compare routes to ${escapeHtml(destination.name)}
              </button>
              <p class="sheet-footnote">Supports streets &amp; numbers, Portuguese postal codes, and all 104 Metro &amp; CP stations.</p>
            `
            : ''
        }
      </div>
    `;

    const triggerLiveSearch = (field, rawVal) => {
      const nextQuery = rawVal.trim();
      if (field === 'origin') {
        store.originSearchQuery = rawVal;
      } else {
        store.destinationSearchQuery = rawVal;
      }

      const activeOrigin = getPlaceById(store.originId, store.customPlaces);
      const listEl = document.getElementById('destination-options-list');
      if (listEl) {
        listEl.innerHTML = renderDestinationOptionsList(
          activeOrigin,
          field,
          nextQuery,
          [],
          nextQuery.length >= 2
        );
      }

      if (geocodeDebounceTimer) clearTimeout(geocodeDebounceTimer);
      if (nextQuery.length < 2) {
        store.geocodeResults = [];
        return;
      }

      geocodeDebounceTimer = setTimeout(async () => {
        try {
          const payload = await api.geocode(nextQuery);
          const latestVal = (
            field === 'origin' ? store.originSearchQuery : store.destinationSearchQuery
          ).trim();
          if (latestVal !== nextQuery) return;

          const enriched = (payload.results || []).map((item) => {
            const place = buildCustomPlace(item);
            store.registerCustomPlace(place);
            return place;
          });
          store.geocodeResults = enriched;

          const currentListEl = document.getElementById('destination-options-list');
          if (currentListEl) {
            currentListEl.innerHTML = renderDestinationOptionsList(
              activeOrigin,
              field,
              nextQuery,
              enriched,
              false
            );
          }
        } catch {
          const currentListEl = document.getElementById('destination-options-list');
          if (currentListEl) {
            currentListEl.innerHTML = renderDestinationOptionsList(
              activeOrigin,
              field,
              nextQuery,
              [],
              false
            );
          }
        }
      }, 260);
    };

    const wirePlannerInput = (inputEl, field) => {
      if (!inputEl) return;
      inputEl.addEventListener('focus', () => {
        if (store.activeSearchField !== field) {
          store.activeSearchField = field;
          if (field === 'origin') {
            store.originSearchQuery = '';
            inputEl.value = '';
          }
          store.geocodeResults = [];
          const rows = sheetRoot.querySelectorAll('.planner-input-row');
          rows.forEach((r) => r.classList.remove('is-active'));
          inputEl.closest('.planner-input-row')?.classList.add('is-active');
          const activeOrigin = getPlaceById(store.originId, store.customPlaces);
          const listEl = document.getElementById('destination-options-list');
          if (listEl) {
            listEl.innerHTML = renderDestinationOptionsList(activeOrigin, field, inputEl.value, [], false);
          }
        }
      });

      inputEl.addEventListener('input', (event) => {
        triggerLiveSearch(field, event.target.value);
      });

      inputEl.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          const firstOption = sheetRoot.querySelector('[data-action="pick-search-place"]');
          if (firstOption) firstOption.click();
        }
      });
    };

    wirePlannerInput(document.getElementById('origin-search-input'), 'origin');
    wirePlannerInput(
      document.getElementById('destination-search-input'),
      isSavingShortcut ? activeField : 'destination'
    );
    return;
  }

  // -------------------------------------------------------------------------
  // 3. Dynamic Station Check-In (All 104 Real Lisbon Metro & CP Stations)
  // -------------------------------------------------------------------------
  if (sheetId === 'station-checkin') {
    const previewTrip = buildTransitCheckInTrip(store.checkInOriginId, store.checkInDestId);
    const { origin, destination, mode } = previewTrip;

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="station-checkin-title">
        <div class="sheet-header-row">
          <div>
            <h2 class="sheet-title" id="station-checkin-title">Station check-in</h2>
            <p class="sheet-subtitle">Start tracking a metro or rail journey right at the gate</p>
          </div>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>

        <div class="station-select-stack">
          <label class="origin-select-wrap">
            <span class="picker-mini-label">BOARDING STATION</span>
            <select class="origin-select-input" data-action="change-checkin-origin">
              ${renderStationSelectOptions(store.checkInOriginId)}
            </select>
          </label>

          <label class="origin-select-wrap">
            <span class="picker-mini-label">DESTINATION STATION</span>
            <select class="origin-select-input" data-action="change-checkin-dest">
              ${renderStationSelectOptions(store.checkInDestId, store.checkInOriginId)}
            </select>
          </label>
        </div>

        <div class="commuter-journey-card">
          <p class="commuter-journey-route">${escapeHtml(origin.stationName || origin.name)} → ${escapeHtml(destination.stationName || destination.name)}</p>
          <p class="commuter-journey-meta">
            ${escapeHtml(mode.durationLabel)} · ${escapeHtml(formatCurrency(mode.costEur))} · ${escapeHtml(formatCo2(mode.co2Kg))} · +${mode.points} pts
          </p>
        </div>

        <div class="sheet-body-copy">
          <p>+${mode.points} points on arrival · ${mode.co2SavedKg} kg CO₂e saved vs driving.</p>
          <p>Use your regular Navegante card or transit ticket at the barrier.</p>
        </div>

        <button type="button" class="primary-action-button sheet-primary-button" data-action="start-station-checkin">
          Check in &amp; start journey
        </button>
      </div>
    `;
    return;
  }

  // -------------------------------------------------------------------------
  // 4a. Display Name & Unique @handle Editor
  // -------------------------------------------------------------------------
  if (sheetId === 'edit-name') {
    const profile = store.serverState?.profile;
    const currentName = profile?.name || 'Guest';
    const currentRawHandle = profile?.rawHandle || (profile?.handle || '').replace(/^@/, '');

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="edit-name-title">
        <div class="sheet-header-row">
          <h2 class="sheet-title" id="edit-name-title">Edit profile</h2>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>
        <p class="sheet-subtitle">Your display name and unique handle appear on your profile and in friends’ circles.</p>

        <label class="email-field-label" for="profile-name-input">DISPLAY NAME</label>
        <input
          id="profile-name-input"
          type="text"
          maxlength="32"
          class="email-field-input"
          value="${escapeHtml(currentName)}"
          placeholder="Guest"
          autocomplete="given-name"
        />

        <label class="email-field-label" for="profile-handle-input">UNIQUE HANDLE</label>
        <div class="handle-input-wrap">
          <span class="handle-input-prefix" aria-hidden="true">@</span>
          <input
            id="profile-handle-input"
            type="text"
            maxlength="20"
            class="handle-input-field"
            value="${escapeHtml(currentRawHandle)}"
            placeholder="your_handle"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
          />
        </div>
        <p id="profile-handle-status" class="handle-availability-status">
          Friends can find you using @${escapeHtml(currentRawHandle)}.
        </p>

        <button type="button" class="primary-action-button sheet-primary-button" data-action="save-display-name">
          Save changes
        </button>
        <button type="button" class="secondary-action-button sheet-secondary-button" data-action="close-sheet">
          Cancel
        </button>
      </div>
    `;

    wireHandleAvailabilityCheck(
      document.getElementById('profile-handle-input'),
      document.getElementById('profile-handle-status')
    );
    return;
  }

  // -------------------------------------------------------------------------
  // 4b. Passwordless Email Link / Cross-Device Sync (2-step Magic Link & Code)
  // -------------------------------------------------------------------------
  if (sheetId === 'link-email') {
    const profile = store.serverState?.profile;
    const isGuest = profile?.isGuest !== false && !profile?.email;
    const pending = store.pendingVerification;

    if (!pending) {
      sheetRoot.innerHTML = `
        <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="link-email-title">
          <div class="sheet-header-row">
            <h2 class="sheet-title" id="link-email-title">
              ${isGuest ? 'Save progress online' : 'Switch email account'}
            </h2>
            <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
          </div>
          <p class="sheet-subtitle">
            ${
              isGuest
                ? 'No password needed. Enter your email to back up this device online, or enter an existing email to merge and sync.'
                : 'Enter another email to verify and switch which online account is active on this device.'
            }
          </p>

          <label class="email-field-label" for="link-email-input">EMAIL ADDRESS</label>
          <input
            id="link-email-input"
            type="email"
            class="email-field-input"
            value=""
            placeholder="you@example.com"
            autocomplete="email"
            inputmode="email"
          />

          <div class="sheet-helper-copy">
            <p>We’ll send a one-time 6-digit code and magic link. Your guest trips and points carry over automatically.</p>
          </div>

          <button type="button" class="primary-action-button sheet-primary-button" data-action="request-email-link">
            Send verification code
          </button>
          <button type="button" class="secondary-action-button sheet-secondary-button" data-action="close-sheet">
            Stay on this device
          </button>
        </div>
      `;
      return;
    }

    const mergeNotice = pending.existingAccount
      ? isGuest
        ? 'An account already exists for this email. Verifying will merge your guest trips and earned points into it.'
        : 'Verifying will switch this device to your existing account for this email.'
      : 'Verifying will upgrade this device account to save online with zero data loss.';

    const localHelper =
      pending.delivery === 'local' && pending.verificationCode
        ? `
          <div class="magic-link-box">
            <span class="picker-mini-label">ONE-TIME VERIFICATION</span>
            <p class="magic-link-code-display">${escapeHtml(pending.verificationCode)}</p>
            <p class="magic-link-caption">
              Enter the 6-digit code below, or tap directly:
            </p>
            <a class="magic-link-anchor" href="${escapeHtml(pending.magicLinkUrl || '#profile')}">
              Open one-tap magic link ›
            </a>
          </div>
        `
        : '';

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="verify-email-title">
        <div class="sheet-header-row">
          <h2 class="sheet-title" id="verify-email-title">Check your verification</h2>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>
        <p class="sheet-subtitle">
          Code sent for <strong>${escapeHtml(pending.email)}</strong> (expires in ${pending.expiresInMinutes || 15} min).
        </p>

        <div class="sheet-helper-copy">
          <p>${escapeHtml(mergeNotice)}</p>
        </div>

        ${localHelper}

        <label class="email-field-label" for="verify-code-input">6-DIGIT VERIFICATION CODE</label>
        <input
          id="verify-code-input"
          type="text"
          maxlength="6"
          inputmode="numeric"
          autocomplete="one-time-code"
          class="email-field-input verification-code-input"
          placeholder="000000"
        />

        <button type="button" class="primary-action-button sheet-primary-button" data-action="verify-email-code">
          Verify &amp; sync account
        </button>
        <button type="button" class="secondary-action-button sheet-secondary-button" data-action="reset-email-step">
          Use a different email
        </button>
      </div>
    `;
    return;
  }

  // -------------------------------------------------------------------------
  // 5. Reward Redemption Confirmation
  // -------------------------------------------------------------------------
  if (sheetId === 'reward-redemption') {
    const catalog = store.serverState?.rewardCatalog || [];
    const reward = catalog.find((item) => item.id === store.selectedRewardId) || {
      id: 'rail-credit-5',
      title: '€5 travel credit',
      pointsCost: store.serverState?.profile?.goalTargetPoints || 500
    };

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="redemption-sheet-title">
        <div id="redemption-confirm-view">
          <h2 class="sheet-title" id="redemption-sheet-title">Use ${reward.pointsCost} points?</h2>
          <p class="sheet-subtitle">${escapeHtml(reward.title)}</p>

          <div class="sheet-body-copy sheet-body-copy--spaced">
            <p>Your available wallet balance will decrease by ${reward.pointsCost} points.</p>
            <p>Your weekly and lifetime impact history stays unchanged.</p>
            <p>A scannable pass and voucher code will be added to Your vouchers.</p>
          </div>

          <button
            type="button"
            class="primary-action-button sheet-primary-button"
            data-action="confirm-redemption"
            data-reward-id="${escapeHtml(reward.id)}"
          >
            Redeem ${escapeHtml(reward.title)}
          </button>
          <button type="button" class="secondary-action-button sheet-secondary-button" data-action="close-sheet">
            Not now
          </button>
        </div>
      </div>
    `;
    return;
  }

  // -------------------------------------------------------------------------
  // 6. Voucher QR Pass Sheet
  // -------------------------------------------------------------------------
  if (sheetId === 'voucher-pass') {
    const voucher = (store.serverState?.redemptions || []).find(
      (v) => String(v.id) === String(store.selectedVoucherId)
    );
    if (!voucher) {
      closeSheet(sheetRoot);
      return;
    }

    const isUsed = voucher.status === 'used';
    const claimedDate = new Date(voucher.redeemed_at).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    });

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="voucher-pass-title">
        <div class="sheet-header-row">
          <div>
            <h2 class="sheet-title" id="voucher-pass-title">${escapeHtml(voucher.reward_title)}</h2>
            <p class="sheet-subtitle">Claimed ${escapeHtml(claimedDate)} · ${isUsed ? 'Already used' : 'Ready to present'}</p>
          </div>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>

        <div class="voucher-pass-card${isUsed ? ' voucher-pass-card--used' : ''}">
          <div class="voucher-qr-frame">
            ${renderVoucherQrSvg(voucher.voucher_code)}
          </div>
          <p class="voucher-pass-code">${escapeHtml(voucher.voucher_code)}</p>
          <span class="voucher-pass-status">${isUsed ? 'USED' : 'ACTIVE TRAVEL PASS'}</span>
        </div>

        <button
          type="button"
          class="secondary-action-button sheet-secondary-button"
          data-action="copy-voucher-code"
          data-code="${escapeHtml(voucher.voucher_code)}"
        >
          Copy voucher code
        </button>

        ${
          !isUsed
            ? `
              <button
                type="button"
                class="primary-action-button sheet-primary-button"
                data-action="mark-voucher-used"
                data-voucher-id="${voucher.id}"
              >
                Mark as used
              </button>
            `
            : `
              <button type="button" class="primary-action-button sheet-primary-button" data-action="close-sheet">
                Done
              </button>
            `
        }
      </div>
    `;
    return;
  }

  // -------------------------------------------------------------------------
  // 7. Trip Detail Sheet
  // -------------------------------------------------------------------------
  if (sheetId === 'trip-detail') {
    const trip = (store.serverState?.recentTrips || []).find(
      (t) => String(t.id) === String(store.selectedTripId)
    );
    if (!trip) {
      closeSheet(sheetRoot);
      return;
    }

    const recordedDate = new Date(trip.created_at).toLocaleString('en-GB', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="trip-detail-title">
        <div class="sheet-header-row">
          <div>
            <h2 class="sheet-title" id="trip-detail-title">${escapeHtml(trip.origin_name)} → ${escapeHtml(trip.destination_name)}</h2>
            <p class="sheet-subtitle">${escapeHtml(trip.mode.toUpperCase())} · ${escapeHtml(recordedDate)} · ${
              trip.started_via === 'gate' ? 'Station check-in' : 'Started in app'
            }</p>
          </div>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>

        <div class="trip-detail-stats-grid">
          <div class="trip-detail-stat-box">
            <span class="trip-detail-stat-value">+${trip.points_earned}</span>
            <span class="trip-detail-stat-label">points earned</span>
          </div>
          <div class="trip-detail-stat-box">
            <span class="trip-detail-stat-value">${trip.distance_km} km</span>
            <span class="trip-detail-stat-label">${escapeHtml(formatDuration(trip.duration_min))}</span>
          </div>
          <div class="trip-detail-stat-box">
            <span class="trip-detail-stat-value">${escapeHtml(formatCurrency(trip.cost_eur))}</span>
            <span class="trip-detail-stat-label">estimated cost</span>
          </div>
          <div class="trip-detail-stat-box">
            <span class="trip-detail-stat-value">${escapeHtml(formatCo2(trip.co2_saved_kg))}</span>
            <span class="trip-detail-stat-label">saved vs car</span>
          </div>
        </div>

        <div class="trip-detail-feedback-block">
          <p class="picker-mini-label">JOURNEY FEEDBACK</p>
          <div class="trip-detail-feedback-row">
            <button
              type="button"
              class="trip-detail-feedback-pill${trip.feedback === 'positive' ? ' is-selected' : ''}"
              data-action="submit-detail-feedback"
              data-trip-id="${trip.id}"
              data-feedback="positive"
            >
              Smooth journey
            </button>
            <button
              type="button"
              class="trip-detail-feedback-pill${trip.feedback === 'negative' ? ' is-selected' : ''}"
              data-action="submit-detail-feedback"
              data-trip-id="${trip.id}"
              data-feedback="negative"
            >
              Could be better
            </button>
          </div>
        </div>

        <button
          type="button"
          class="primary-action-button sheet-primary-button"
          data-action="replay-trip-route"
          data-origin-id="${escapeHtml(trip.origin_id)}"
          data-destination-id="${escapeHtml(trip.destination_id)}"
        >
          Plan this route again
        </button>
      </div>
    `;
    return;
  }

  // -------------------------------------------------------------------------
  // 8. Full Trip History Sheet (Filterable by Mode)
  // -------------------------------------------------------------------------
  if (sheetId === 'full-history') {
    const allTrips = store.serverState?.recentTrips || [];
    const filter = store.historyModeFilter;
    const filters = [
      { id: 'all', label: 'All' },
      { id: 'walk', label: 'Walk' },
      { id: 'bike', label: 'Bike' },
      { id: 'transit', label: 'Transit' },
      { id: 'car', label: 'Car' }
    ];

    const filtered = allTrips.filter((trip) => {
      if (filter === 'all') return true;
      if (filter === 'transit') return trip.mode === 'rail' || trip.mode === 'metro';
      return trip.mode === filter;
    });

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="history-sheet-title">
        <div class="sheet-header-row">
          <h2 class="sheet-title" id="history-sheet-title">All journeys</h2>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>

        <div class="gate-station-tabs">
          ${filters
            .map(
              (f) => `
                <button
                  type="button"
                  class="gate-station-pill${f.id === filter ? ' is-selected' : ''}"
                  data-action="filter-history"
                  data-filter="${f.id}"
                >
                  ${f.label}
                </button>
              `
            )
            .join('')}
        </div>

        <ul class="activity-history-list" style="margin-top: 14px;">
          ${
            filtered.length === 0
              ? `<li class="sheet-subtitle">No trips recorded for this filter.</li>`
              : filtered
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
                          <span class="activity-history-delta activity-history-delta--positive">+${trip.points_earned} pts</span>
                        </button>
                      </li>
                    `
                  )
                  .join('')
          }
        </ul>
      </div>
    `;
    return;
  }

  // -------------------------------------------------------------------------
  // 9. Full Points Ledger Sheet
  // -------------------------------------------------------------------------
  if (sheetId === 'full-ledger') {
    const ledger = store.serverState?.ledger || [];
    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="ledger-sheet-title">
        <div class="sheet-header-row">
          <h2 class="sheet-title" id="ledger-sheet-title">Points ledger</h2>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>

        <ul class="activity-history-list" style="margin-top: 14px;">
          ${ledger
            .map((entry) => {
              const isPos = entry.delta >= 0;
              return `
                <li class="activity-history-row">
                  <div>
                    <div class="activity-history-title">${escapeHtml(entry.description)}</div>
                    <div class="activity-history-meta">Balance: ${entry.balance_after} pts</div>
                  </div>
                  <span class="activity-history-delta ${
                    isPos ? 'activity-history-delta--positive' : 'activity-history-delta--negative'
                  }">
                    ${isPos ? '+' : ''}${entry.delta} pts
                  </span>
                </li>
              `;
            })
            .join('')}
        </ul>
      </div>
    `;
    return;
  }

  // -------------------------------------------------------------------------
  // 10. Find & Request Friend by Unique @handle
  // -------------------------------------------------------------------------
  if (sheetId === 'add-friend') {
    const myHandle = store.serverState?.profile?.handle || '@guest';

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="add-friend-title">
        <div class="sheet-header-row">
          <h2 class="sheet-title" id="add-friend-title">Find a friend</h2>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>
        <p class="sheet-subtitle">Search by their unique handle to send a mutual friend request.</p>

        <label class="email-field-label" for="friend-handle-input">FRIEND’S HANDLE</label>
        <div class="handle-search-row">
          <div class="handle-input-wrap handle-input-wrap--flex">
            <span class="handle-input-prefix" aria-hidden="true">@</span>
            <input
              id="friend-handle-input"
              type="text"
              maxlength="21"
              class="handle-input-field"
              value="${escapeHtml(store.friendLookupQuery.replace(/^@+/, ''))}"
              placeholder="sofia_lx"
              autocapitalize="none"
              autocorrect="off"
              spellcheck="false"
            />
          </div>
          <button type="button" class="handle-search-button" data-action="lookup-friend-handle">
            Find
          </button>
        </div>

        <div id="friend-lookup-result" class="friend-lookup-container">
          ${renderFriendLookupResultHtml()}
        </div>

        <div class="share-own-handle-bar">
          <div>
            <span class="picker-mini-label">YOUR HANDLE</span>
            <p class="share-own-handle-value">${escapeHtml(myHandle)}</p>
          </div>
          <button
            type="button"
            class="handle-copy-chip"
            data-action="copy-own-handle"
            data-handle="${escapeHtml(myHandle)}"
          >
            Copy
          </button>
        </div>
      </div>
    `;

    const handleInput = document.getElementById('friend-handle-input');
    if (handleInput) {
      const runLookup = async (rawVal) => {
        const cleaned = rawVal.trim().replace(/^@+/, '').toLowerCase();
        store.friendLookupQuery = cleaned;
        const resultEl = document.getElementById('friend-lookup-result');
        if (cleaned.length < 3) {
          store.friendLookupResult = null;
          store.friendLookupLoading = false;
          if (resultEl) resultEl.innerHTML = renderFriendLookupResultHtml();
          return;
        }
        store.friendLookupLoading = true;
        if (resultEl) resultEl.innerHTML = renderFriendLookupResultHtml();
        try {
          const res = await api.lookupUserByHandle(cleaned);
          if (store.friendLookupQuery !== cleaned) return;
          store.friendLookupResult = res;
        } catch {
          store.friendLookupResult = { found: false, reason: 'Could not look up handle right now.' };
        } finally {
          store.friendLookupLoading = false;
          const currentEl = document.getElementById('friend-lookup-result');
          if (currentEl) currentEl.innerHTML = renderFriendLookupResultHtml();
        }
      };

      handleInput.addEventListener('input', (event) => {
        const val = event.target.value;
        store.friendLookupQuery = val.trim().replace(/^@+/, '').toLowerCase();
        if (friendLookupDebounceTimer) clearTimeout(friendLookupDebounceTimer);
        friendLookupDebounceTimer = setTimeout(() => {
          void runLookup(val);
        }, 280);
      });

      handleInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          if (friendLookupDebounceTimer) clearTimeout(friendLookupDebounceTimer);
          void runLookup(handleInput.value);
        }
      });
    }
    return;
  }

  // -------------------------------------------------------------------------
  // 10b. Challenge Detail Sheet
  // -------------------------------------------------------------------------
  if (sheetId === 'challenge-detail') {
    const challenge = (store.serverState?.challenges || []).find(
      (c) => c.id === store.selectedChallengeId
    );
    if (!challenge) {
      closeSheet(sheetRoot);
      return;
    }

    const weekRange = store.serverState?.weekly?.dateRange || 'THIS WEEK';
    const progressPct = Math.min(100, Math.round((challenge.userTrips / challenge.targetTrips) * 100));
    const friendsJoined = challenge.friendsJoined || [];

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="challenge-detail-title">
        <div class="sheet-header-row">
          <div>
            <span class="reward-cost-badge">
              ${challenge.completed ? `COMPLETED · +${challenge.bonusPoints} PTS` : `+${challenge.bonusPoints} BONUS PTS`}
            </span>
            <h2 class="sheet-title" id="challenge-detail-title" style="margin-top: 10px;">
              ${escapeHtml(challenge.title)}
            </h2>
            <p class="sheet-subtitle">${escapeHtml(weekRange)} · ${escapeHtml(challenge.qualifyingLabel)}</p>
          </div>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>

        <p class="sheet-body-copy">${escapeHtml(challenge.subtitle)}</p>

        <div class="challenge-detail-progress-card">
          <div class="challenge-detail-progress-top">
            <span class="challenge-detail-progress-label">Your weekly progress</span>
            <span class="challenge-detail-progress-count">${challenge.userTrips} / ${challenge.targetTrips} ${escapeHtml(challenge.unitLabel)}</span>
          </div>
          <div class="goal-progress-track">
            <div class="goal-progress-fill" style="width: ${progressPct}%"></div>
          </div>
          <p class="challenge-detail-progress-note">
            ${
              challenge.completed
                ? `Goal reached! +${challenge.bonusPoints} bonus points were added to your wallet.`
                : challenge.joined
                  ? `Complete ${Math.max(1, challenge.targetTrips - challenge.userTrips)} more qualifying ${
                      challenge.targetTrips - challenge.userTrips === 1 ? 'trip' : 'trips'
                    } this week to earn +${challenge.bonusPoints} bonus points.`
                  : `Join to start counting qualifying trips toward +${challenge.bonusPoints} bonus points.`
            }
          </p>
        </div>

        <div class="device-status-grid">
          <div class="device-status-row">
            <span class="device-status-label">People joined this week</span>
            <span class="device-status-value">${challenge.participantsCount}</span>
          </div>
          <div class="device-status-row">
            <span class="device-status-label">Collective trips logged</span>
            <span class="device-status-value">${challenge.totalTrips} ${escapeHtml(challenge.unitLabel)}</span>
          </div>
          <div class="device-status-row">
            <span class="device-status-label">Qualifying modes</span>
            <span class="device-status-value">${escapeHtml(challenge.qualifyingLabel)}</span>
          </div>
        </div>

        ${
          friendsJoined.length > 0
            ? `
              <div class="challenge-friends-block">
                <span class="picker-mini-label">FRIENDS IN THIS CHALLENGE</span>
                <ul class="challenge-friends-list">
                  ${friendsJoined
                    .map(
                      (f) => `
                        <li class="challenge-friend-pill">
                          <span>${escapeHtml(f.name)} <span class="friend-handle">${escapeHtml(f.handle)}</span></span>
                          <strong>${f.userTrips}/${challenge.targetTrips}${f.completed ? ' ✓' : ''}</strong>
                        </li>
                      `
                    )
                    .join('')}
                </ul>
              </div>
            `
            : ''
        }

        <button
          type="button"
          class="${challenge.joined ? 'secondary-action-button' : 'primary-action-button'} sheet-primary-button"
          data-action="toggle-challenge"
          data-challenge-id="${escapeHtml(challenge.id)}"
          data-joined="${challenge.joined ? 'false' : 'true'}"
          data-refresh-sheet="challenge-detail"
        >
          ${challenge.joined ? 'Leave challenge' : 'Join challenge'}
        </button>
        <button type="button" class="secondary-action-button sheet-secondary-button" data-action="close-sheet">
          Close
        </button>
      </div>
    `;
    return;
  }

  // -------------------------------------------------------------------------
  // 11. Confirm Cancel Active Trip Sheet
  // -------------------------------------------------------------------------
  if (sheetId === 'confirm-cancel-trip') {
    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="cancel-trip-title">
        <h2 class="sheet-title" id="cancel-trip-title">Cancel this journey?</h2>
        <p class="sheet-subtitle">No points or CO₂e savings will be recorded for an unfinished trip.</p>

        <button type="button" class="primary-action-button sheet-primary-button" data-action="confirm-cancel-trip">
          Yes, cancel journey
        </button>
        <button type="button" class="secondary-action-button sheet-secondary-button" data-action="close-sheet">
          Keep going
        </button>
      </div>
    `;
    return;
  }

  // -------------------------------------------------------------------------
  // 12. Device & Account Management Sheet (Privacy, Discard Guest / Sign Out)
  // -------------------------------------------------------------------------
  if (sheetId === 'settings-data') {
    const profile = store.serverState?.profile;
    const isGuest = profile?.isGuest !== false && !profile?.email;
    const deviceTag = profile?.shortDeviceTag || 'LOCAL';
    const userHandle = profile?.handle || '@guest';
    const isDiscoverable = profile?.isDiscoverable !== false;
    const devicesCount = profile?.linkedDevicesCount || 1;
    const storageStatus =
      store.storagePersisted === true
        ? 'Persistent browser storage enabled'
        : 'Standard browser cookie storage';

    sheetRoot.innerHTML = `
      <div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="settings-sheet-title">
        <div class="sheet-header-row">
          <h2 class="sheet-title" id="settings-sheet-title">Device &amp; account</h2>
          <button type="button" class="sheet-close-button" data-action="close-sheet" aria-label="Close">×</button>
        </div>
        <p class="sheet-subtitle">
          ${
            isGuest
              ? 'This browser is tagged with an automatic anonymous session, no login required.'
              : `This device is signed into your online account (${escapeHtml(profile.email)}).`
          }
        </p>

        <div class="device-status-grid">
          <div class="device-status-row">
            <span class="device-status-label">Your handle</span>
            <span class="device-status-value">${escapeHtml(userHandle)}</span>
          </div>
          <div class="device-status-row">
            <span class="device-status-label">Findable by handle</span>
            <button
              type="button"
              class="privacy-toggle-pill${isDiscoverable ? ' is-on' : ''}"
              data-action="toggle-discoverable"
              data-discoverable="${isDiscoverable ? 'false' : 'true'}"
            >
              ${isDiscoverable ? 'ON' : 'OFF'}
            </button>
          </div>
          <div class="device-status-row">
            <span class="device-status-label">Device tag</span>
            <span class="device-status-value">#${escapeHtml(deviceTag)}</span>
          </div>
          <div class="device-status-row">
            <span class="device-status-label">Account mode</span>
            <span class="device-status-value">${
              isGuest
                ? 'Guest (this device)'
                : `Online (${devicesCount} ${devicesCount === 1 ? 'device' : 'devices'})`
            }</span>
          </div>
          <div class="device-status-row">
            <span class="device-status-label">Browser storage</span>
            <span class="device-status-value">${escapeHtml(storageStatus)}</span>
          </div>
        </div>

        <div class="commuter-journey-card">
          <p class="commuter-journey-route">
            ${isGuest ? 'Discard guest account' : 'Sign out of this device'}
          </p>
          <p class="commuter-journey-meta">
            ${
              isGuest
                ? 'Permanently throws away this disposable guest account, trips, and vouchers, and issues a fresh guest session with 50 starter points.'
                : 'Removes this device from your online account without deleting your saved data. You can sign back in anytime via email.'
            }
          </p>
        </div>

        <button type="button" class="secondary-action-button sheet-primary-button" data-action="start-app-tour">
          Replay app tour
        </button>
        <button type="button" class="secondary-action-button sheet-secondary-button danger-action-button" data-action="discard-account">
          ${isGuest ? 'Discard guest account' : 'Sign out this device'}
        </button>
        <button type="button" class="primary-action-button sheet-secondary-button" data-action="close-sheet">
          Close
        </button>
      </div>
    `;
  }
}
