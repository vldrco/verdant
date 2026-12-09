import { LISBON_PLACES, buildCustomPlace } from '../data/lisbon.js';
import { LISBON_TRANSIT } from '../data/lisbonTransit.js';
import { store } from '../state/store.js';

let activeMapInstance = null;
let liveBeaconMarker = null;
let activeRouteLayerGroup = null;
let activeTransitGroup = null;

export function destroyActiveMap() {
  if (activeMapInstance) {
    activeMapInstance.remove();
    activeMapInstance = null;
    liveBeaconMarker = null;
    activeRouteLayerGroup = null;
    activeTransitGroup = null;
  }
}

function attachBaseTileLayer(map) {
  if (typeof window.L === 'undefined') return;

  const cartoApiKey = store.serverState?.config?.cartoApiKey;
  if (cartoApiKey) {
    window.L.tileLayer(
      `https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(
        cartoApiKey
      )}`,
      {
        subdomains: 'abcd',
        maxZoom: 20,
        minZoom: 11,
        className: 'verdant-map-tiles',
        attribution: '© OpenStreetMap contributors © CARTO'
      }
    ).addTo(map);
    return;
  }

  window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    minZoom: 11,
    className: 'verdant-map-tiles',
    attribution: '© OpenStreetMap contributors'
  }).addTo(map);
}

/**
 * Create ordered Leaflet panes so transit lines sit cleanly beneath active routes & markers.
 */
function ensureMapPanes(map) {
  if (!map.getPane('transitLinesPane')) {
    const linesPane = map.createPane('transitLinesPane');
    linesPane.style.zIndex = '340';
  }
  if (!map.getPane('transitStationsPane')) {
    const stationsPane = map.createPane('transitStationsPane');
    stationsPane.style.zIndex = '370';
  }
  if (!map.getPane('activeRoutePane')) {
    const routePane = map.createPane('activeRoutePane');
    routePane.style.zIndex = '430';
  }
}

/**
 * Build a Citymapper-style Leaflet LayerGroup for Lisbon Metro & CP suburban rail.
 */
function buildTransitLayerGroup(map, { subtle = false, onSelectStation = null } = {}) {
  if (typeof window.L === 'undefined') return null;

  ensureMapPanes(map);
  const group = window.L.layerGroup();

  const railLines = LISBON_TRANSIT.lines.filter((l) => l.kind === 'rail');
  const metroLines = LISBON_TRANSIT.lines.filter((l) => l.kind === 'metro');

  // 1. Draw CP suburban rail lines first (subtle dashed rail look)
  for (const line of railLines) {
    window.L.polyline(line.coordinates, {
      pane: 'transitLinesPane',
      color: '#ffffff',
      weight: subtle ? 4.5 : 5.5,
      opacity: subtle ? 0.55 : 0.85,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    }).addTo(group);

    window.L.polyline(line.coordinates, {
      pane: 'transitLinesPane',
      color: line.color,
      weight: subtle ? 2.2 : 2.8,
      opacity: subtle ? 0.42 : 0.78,
      dashArray: '6 4',
      lineCap: 'round',
      lineJoin: 'round',
      interactive: !subtle
    })
      .bindTooltip(`${line.name} (CP Rail)`, { sticky: true, className: 'transit-line-tooltip' })
      .addTo(group);
  }

  // 2. Draw all 4 official Metropolitano de Lisboa lines boldly on top
  for (const line of metroLines) {
    window.L.polyline(line.coordinates, {
      pane: 'transitLinesPane',
      color: '#ffffff',
      weight: subtle ? 5.5 : 7.5,
      opacity: subtle ? 0.65 : 0.94,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false
    }).addTo(group);

    window.L.polyline(line.coordinates, {
      pane: 'transitLinesPane',
      color: line.color,
      weight: subtle ? 3 : 4.5,
      opacity: subtle ? 0.52 : 0.92,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: !subtle
    })
      .bindTooltip(`${line.name} · Metro`, { sticky: true, className: 'transit-line-tooltip' })
      .addTo(group);
  }

  // 3. Draw station circles & Citymapper interchange hubs
  for (const station of LISBON_TRANSIT.stations) {
    const isMetro = station.kinds.includes('metro');
    const primaryColor = station.colors[0] || '#183f32';

    const circle = window.L.circleMarker([station.lat, station.lng], {
      pane: 'transitStationsPane',
      radius: subtle
        ? station.isInterchange
          ? 4
          : 2.5
        : station.isInterchange
          ? 6
          : isMetro
            ? 4.2
            : 3.3,
      color: station.isInterchange ? '#183f32' : primaryColor,
      weight: station.isInterchange ? 2.5 : isMetro ? 2.2 : 1.8,
      fillColor: '#ffffff',
      fillOpacity: subtle ? 0.75 : 1,
      opacity: subtle ? 0.6 : 1,
      interactive: !subtle
    });

    if (!subtle) {
      const dotsHtml = station.colors
        .map((c) => `<span class="transit-tooltip-dot" style="background:${c}"></span>`)
        .join('');
      const modeTag = station.kinds.includes('metro') && station.kinds.includes('rail')
        ? 'Metro · Rail'
        : isMetro
          ? 'Metro'
          : 'CP Rail';

      circle.bindTooltip(
        `<span class="transit-tooltip-content">${dotsHtml}<span>${station.name}</span><span class="transit-tooltip-tag">${modeTag}</span></span>`,
        {
          direction: 'top',
          offset: [0, -6],
          className: 'transit-station-tooltip'
        }
      );

      if (onSelectStation) {
        circle.on('click', (event) => {
          window.L.DomEvent.stopPropagation(event);
          onSelectStation(station);
        });
      }
    }

    circle.addTo(group);
  }

  return group;
}

/**
 * Toggle the Lisbon Metro & CP Rail transit overlay on/off in place.
 */
export function setTransitLayerVisible(visible) {
  if (!activeMapInstance || !activeTransitGroup) return;
  if (visible) {
    if (!activeMapInstance.hasLayer(activeTransitGroup)) {
      activeTransitGroup.addTo(activeMapInstance);
    }
  } else if (activeMapInstance.hasLayer(activeTransitGroup)) {
    activeMapInstance.removeLayer(activeTransitGroup);
  }
}

/**
 * Interpolate a point along a polyline by cumulative arc length for t in [0, 1].
 */
export function interpolatePolyline(points, fraction) {
  if (!points || points.length === 0) return [38.7223, -9.1393];
  if (points.length === 1 || fraction <= 0) return points[0];
  if (fraction >= 1) return points[points.length - 1];

  const lengths = [0];
  let totalLength = 0;
  for (let i = 1; i < points.length; i += 1) {
    const dLat = points[i][0] - points[i - 1][0];
    const dLng = points[i][1] - points[i - 1][1];
    totalLength += Math.hypot(dLat, dLng);
    lengths.push(totalLength);
  }

  if (totalLength === 0) return points[0];

  const targetDist = totalLength * fraction;
  for (let i = 1; i < lengths.length; i += 1) {
    if (lengths[i] >= targetDist) {
      const segLen = lengths[i] - lengths[i - 1] || 1;
      const localT = (targetDist - lengths[i - 1]) / segLen;
      const [lat1, lng1] = points[i - 1];
      const [lat2, lng2] = points[i];
      return [lat1 + (lat2 - lat1) * localT, lng1 + (lng2 - lng1) * localT];
    }
  }

  return points[points.length - 1];
}

/**
 * Render either a multi-leg color-coded public transport route (Metro + CP Rail + walk connectors)
 * or a single-mode road polyline (walk, bike, car) into a clean LayerGroup.
 */
function renderActiveRouteLayers(map, { polyline, modeId, legs = null }) {
  if (typeof window.L === 'undefined' || !map) return null;
  ensureMapPanes(map);

  if (activeRouteLayerGroup && map.hasLayer(activeRouteLayerGroup)) {
    map.removeLayer(activeRouteLayerGroup);
  }

  const group = window.L.layerGroup();
  const boundsPoints = [];

  if (Array.isArray(legs) && legs.length > 0) {
    for (const leg of legs) {
      const coords = Array.isArray(leg.coordinates) ? leg.coordinates : [];
      if (coords.length >= 2) {
        for (const pt of coords) boundsPoints.push(pt);
        const isPedestrian = leg.kind === 'walk' || leg.kind === 'transfer';

        // White outer casing for strong contrast over CARTO Voyager
        window.L.polyline(coords, {
          pane: 'activeRoutePane',
          color: '#ffffff',
          weight: isPedestrian ? 6.5 : 9.5,
          opacity: 0.96,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false
        }).addTo(group);

        window.L.polyline(coords, {
          pane: 'activeRoutePane',
          color: isPedestrian ? '#183f32' : leg.color || '#183f32',
          weight: isPedestrian ? 3.4 : 5.6,
          opacity: 1,
          dashArray: isPedestrian ? '4 7' : null,
          lineCap: 'round',
          lineJoin: 'round',
          interactive: false
        }).addTo(group);

        // Station node markers at the boarding and alighting ends of each Metro/CP leg
        if (!isPedestrian) {
          const startPt = coords[0];
          const endPt = coords[coords.length - 1];
          for (const endpoint of [startPt, endPt]) {
            window.L.circleMarker(endpoint, {
              pane: 'activeRoutePane',
              radius: 5.5,
              color: leg.color || '#183f32',
              weight: 2.8,
              fillColor: '#ffffff',
              fillOpacity: 1,
              interactive: false
            }).addTo(group);
          }
        }
      } else if (coords.length === 1) {
        boundsPoints.push(coords[0]);
      }
    }
  } else if (Array.isArray(polyline) && polyline.length >= 2) {
    for (const pt of polyline) boundsPoints.push(pt);
    const isDashed = modeId === 'walk';
    const strokeColor = modeId === 'car' ? '#667469' : '#183f32';

    window.L.polyline(polyline, {
      pane: 'activeRoutePane',
      color: '#ffffff',
      weight: 8.5,
      opacity: 0.95,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(group);

    window.L.polyline(polyline, {
      pane: 'activeRoutePane',
      color: strokeColor,
      weight: 4.5,
      opacity: 1,
      dashArray: isDashed ? '6 6' : null,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(group);
  }

  group.addTo(map);
  activeRouteLayerGroup = group;

  if (boundsPoints.length >= 2) {
    map.fitBounds(window.L.latLngBounds(boundsPoints), { padding: [34, 34] });
  }
  return group;
}

/**
 * Replace the active preview/trip route geometry in place when street geometry loads.
 */
export function updateActiveRoutePolyline(
  coordinates,
  fractionAlongRoute = null,
  { modeId = 'walk', legs = null } = {}
) {
  if (!activeMapInstance) return;
  if ((!Array.isArray(legs) || legs.length === 0) && (!coordinates || coordinates.length < 2)) return;

  renderActiveRouteLayers(activeMapInstance, { polyline: coordinates, modeId, legs });

  if (liveBeaconMarker && typeof fractionAlongRoute === 'number' && Array.isArray(coordinates) && coordinates.length >= 2) {
    liveBeaconMarker.setLatLng(interpolatePolyline(coordinates, fractionAlongRoute));
  }
}

/**
 * Mount interactive Lisbon exploration map with Citymapper-style Metro/Rail overlays.
 */
export function mountHomeMap(
  container,
  {
    originId,
    customPlaces = {},
    droppedPinPreview = null,
    showTransitLayer = true,
    onSelectDestination,
    onOpenCheckIn,
    onDropPin,
    onSelectTransitStation
  }
) {
  destroyActiveMap();
  if (!container || typeof window.L === 'undefined') return null;

  const customOrigin = customPlaces[originId];
  const center = droppedPinPreview
    ? [droppedPinPreview.lat, droppedPinPreview.lng]
    : customOrigin
      ? [customOrigin.lat, customOrigin.lng]
      : [38.723, -9.144];

  const map = window.L.map(container, {
    center,
    zoom: 13,
    zoomControl: false,
    attributionControl: false
  });

  attachBaseTileLayer(map);

  activeTransitGroup = buildTransitLayerGroup(map, {
    subtle: false,
    onSelectStation: (station) => {
      if (onSelectTransitStation) {
        onSelectTransitStation(station);
      } else {
        const customPlace = buildCustomPlace({
          id: `station-${station.id}`,
          name: station.name,
          area: station.lines.join(' · '),
          lat: station.lat,
          lng: station.lng
        });
        store.registerCustomPlace(customPlace);
        if (onSelectDestination) onSelectDestination(customPlace.id);
      }
    }
  });

  if (showTransitLayer && activeTransitGroup) {
    activeTransitGroup.addTo(map);
  }

  // Only show the active origin, an active dropped pin preview (if any), and the 6 clean Lisbon hubs
  const keyHubIds = new Set(['alameda', 'praca-comercio', 'belem', 'cais-sodre', 'parque-nacoes', 'lx-factory']);
  const hubsToRender = [];
  const seenIds = new Set();

  const pushUnique = (place) => {
    if (!place || !place.id || seenIds.has(place.id)) return;
    seenIds.add(place.id);
    hubsToRender.push(place);
  };

  if (customOrigin) pushUnique(customOrigin);
  if (droppedPinPreview) pushUnique(droppedPinPreview);
  for (const place of LISBON_PLACES) {
    if (place.id === originId || keyHubIds.has(place.id)) {
      pushUnique(place);
    }
  }

  hubsToRender.forEach((place) => {
    const isOrigin = place.id === originId;
    const isDroppedPin = droppedPinPreview && place.id === droppedPinPreview.id;
    const chipClass = isOrigin
      ? 'map-pin-chip map-pin-chip--origin'
      : isDroppedPin
        ? 'map-pin-chip map-pin-chip--gate'
        : 'map-pin-chip';
    const labelIdAttr = isDroppedPin ? ' id="map-dropped-pin-label"' : '';
    const icon = window.L.divIcon({
      className: 'verdant-destination-marker',
      html: `
        <div class="${chipClass}">
          <span class="map-pin-chip-dot"></span>
          <span class="map-pin-chip-label"${labelIdAttr}>${place.name}</span>
        </div>
      `,
      iconSize: [0, 0],
      iconAnchor: [12, 12]
    });

    const marker = window.L.marker([place.lat, place.lng], {
      icon,
      zIndexOffset: isOrigin ? 900 : place.isCustom ? 700 : 100
    }).addTo(map);

    marker.on('click', (event) => {
      window.L.DomEvent.stopPropagation(event);
      if (isOrigin) {
        onOpenCheckIn();
      } else {
        onSelectDestination(place.id);
      }
    });
  });

  if (onDropPin) {
    map.on('click', (event) => {
      onDropPin(event.latlng.lat, event.latlng.lng);
    });
  }

  activeMapInstance = map;
  requestAnimationFrame(() => map.invalidateSize());
  return map;
}

/**
 * Mount interactive Route Preview map with subtle Metro/Rail backdrop & bold route legs.
 */
export function mountRoutePreviewMap(container, { origin, destination, polyline, modeId, legs = null }) {
  destroyActiveMap();
  if (!container || typeof window.L === 'undefined') return null;

  const map = window.L.map(container, {
    center: [origin.lat, origin.lng],
    zoom: 13,
    zoomControl: false,
    attributionControl: false
  });

  attachBaseTileLayer(map);
  ensureMapPanes(map);

  if (store.showTransitLayer) {
    activeTransitGroup = buildTransitLayerGroup(map, { subtle: true });
    if (activeTransitGroup) activeTransitGroup.addTo(map);
  }

  renderActiveRouteLayers(map, { polyline, modeId, legs });

  const originIcon = window.L.divIcon({
    className: 'verdant-destination-marker',
    html: `<div class="map-pin-chip map-pin-chip--origin"><span class="map-pin-chip-dot"></span><span class="map-pin-chip-label">${origin.name}</span></div>`,
    iconSize: [0, 0],
    iconAnchor: [10, 10]
  });

  const destIcon = window.L.divIcon({
    className: 'verdant-destination-marker',
    html: `<div class="map-pin-chip"><span class="map-pin-chip-dot"></span><span class="map-pin-chip-label">${destination.name}</span></div>`,
    iconSize: [0, 0],
    iconAnchor: [10, 10]
  });

  window.L.marker([origin.lat, origin.lng], { icon: originIcon, zIndexOffset: 800 }).addTo(map);
  window.L.marker([destination.lat, destination.lng], { icon: destIcon, zIndexOffset: 800 }).addTo(map);

  activeMapInstance = map;
  requestAnimationFrame(() => map.invalidateSize());
  return map;
}

/**
 * Mount Active Trip map with subtle Metro/Rail context and live GPS beacon.
 */
export function mountActiveTripMap(
  container,
  { origin, destination, polyline, modeId, legs = null, fractionAlongRoute, liveLat = null, liveLng = null }
) {
  destroyActiveMap();
  if (!container || typeof window.L === 'undefined') return null;

  const map = window.L.map(container, {
    center: [origin.lat, origin.lng],
    zoom: 13,
    zoomControl: false,
    attributionControl: false
  });

  attachBaseTileLayer(map);
  ensureMapPanes(map);

  if (store.showTransitLayer) {
    activeTransitGroup = buildTransitLayerGroup(map, { subtle: true });
    if (activeTransitGroup) activeTransitGroup.addTo(map);
  }

  renderActiveRouteLayers(map, { polyline, modeId, legs });

  const originIcon = window.L.divIcon({
    className: 'verdant-destination-marker',
    html: `<div class="map-pin-chip"><span class="map-pin-chip-dot"></span><span class="map-pin-chip-label">${origin.name}</span></div>`,
    iconSize: [0, 0],
    iconAnchor: [10, 10]
  });

  const destIcon = window.L.divIcon({
    className: 'verdant-destination-marker',
    html: `<div class="map-pin-chip"><span class="map-pin-chip-dot"></span><span class="map-pin-chip-label">${destination.name}</span></div>`,
    iconSize: [0, 0],
    iconAnchor: [10, 10]
  });

  window.L.marker([origin.lat, origin.lng], { icon: originIcon, zIndexOffset: 700 }).addTo(map);
  window.L.marker([destination.lat, destination.lng], { icon: destIcon, zIndexOffset: 700 }).addTo(map);

  const beaconPos =
    typeof liveLat === 'number' && typeof liveLng === 'number'
      ? [liveLat, liveLng]
      : interpolatePolyline(polyline, fractionAlongRoute);

  const beaconIcon = window.L.divIcon({
    className: 'map-live-beacon-wrapper',
    html: `
      <div class="map-live-beacon">
        <span class="map-live-beacon-halo"></span>
        <span class="map-live-beacon-dot"></span>
      </div>
    `,
    iconSize: [34, 34],
    iconAnchor: [17, 17]
  });

  liveBeaconMarker = window.L.marker(beaconPos, {
    icon: beaconIcon,
    zIndexOffset: 1000
  }).addTo(map);

  activeMapInstance = map;
  requestAnimationFrame(() => map.invalidateSize());
  return map;
}

export function updateActiveTripBeaconCoord(lat, lng) {
  if (!liveBeaconMarker || !activeMapInstance) return;
  liveBeaconMarker.setLatLng([lat, lng]);
  activeMapInstance.panTo([lat, lng], { animate: true, duration: 0.45 });
}
