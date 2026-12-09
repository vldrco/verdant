import { LISBON_TRANSIT_GRAPH } from './lisbonTransitGraph.js';
import { getNearestTransitStationMeta } from '../services/transitRouter.js';

/**
 * Curated Lisbon hubs, neighborhoods, and transit station metadata.
 */
export const LISBON_PLACES = [
  {
    id: 'alameda',
    name: 'Alameda',
    area: 'Arroios · Metro Green & Red',
    lat: 38.7372,
    lng: -9.1338,
    metroLine: 'Green / Red',
    stationName: 'Alameda',
    streetCorridor: 'Av. Almirante Reis',
    isDefaultOrigin: true
  },
  {
    id: 'praca-comercio',
    name: 'Praça do Comércio',
    area: 'Baixa · Riverside square',
    lat: 38.7075,
    lng: -9.1365,
    metroLine: 'Blue',
    stationName: 'Terreiro do Paço',
    streetCorridor: 'Rua da Prata'
  },
  {
    id: 'belem',
    name: 'Belém',
    area: 'Riverfront · Cultural district',
    lat: 38.6956,
    lng: -9.2064,
    metroLine: 'Cascais Rail',
    stationName: 'Belém',
    streetCorridor: 'Av. Brasília cycleway'
  },
  {
    id: 'cais-sodre',
    name: 'Cais do Sodré',
    area: 'Tagus hub · Metro Green & Ferry',
    lat: 38.7061,
    lng: -9.1449,
    metroLine: 'Green',
    stationName: 'Cais do Sodré',
    streetCorridor: 'Av. 24 de Julho'
  },
  {
    id: 'baixa-chiado',
    name: 'Baixa-Chiado',
    area: 'Historic centre · Metro Blue & Green',
    lat: 38.7106,
    lng: -9.14,
    metroLine: 'Blue / Green',
    stationName: 'Baixa-Chiado',
    streetCorridor: 'Rua Garrett'
  },
  {
    id: 'parque-nacoes',
    name: 'Parque das Nações',
    area: 'Oriente · Waterfront park',
    lat: 38.7677,
    lng: -9.0992,
    metroLine: 'Red',
    stationName: 'Oriente',
    streetCorridor: 'Av. Infante Dom Henrique'
  },
  {
    id: 'marques-pombal',
    name: 'Marquês de Pombal',
    area: 'Midtown · Metro Blue & Yellow',
    lat: 38.7253,
    lng: -9.15,
    metroLine: 'Blue / Yellow',
    stationName: 'Marquês de Pombal',
    streetCorridor: 'Av. da Liberdade'
  },
  {
    id: 'campo-grande',
    name: 'Campo Grande',
    area: 'University district · Metro Green & Yellow',
    lat: 38.7601,
    lng: -9.1579,
    metroLine: 'Green / Yellow',
    stationName: 'Campo Grande',
    streetCorridor: 'Av. do Brasil'
  },
  {
    id: 'lx-factory',
    name: 'LX Factory',
    area: 'Alcântara · Creative hub',
    lat: 38.7035,
    lng: -9.1788,
    metroLine: 'Tram 15E / Rail',
    stationName: 'Alcântara-Mar',
    streetCorridor: 'Rua Rodrigues de Faria'
  },
  {
    id: 'city-museum',
    name: 'Museu de Lisboa',
    area: 'Campo Grande · Palácio Pimenta',
    lat: 38.7556,
    lng: -9.1567,
    metroLine: 'Yellow',
    stationName: 'Campo Grande',
    streetCorridor: 'Alameda da Universidade'
  }
];

/**
 * Strip accents and lowercase for fuzzy Portuguese street/station matching.
 */
export function normalizeSearchText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

let cachedStationPlaces = null;

/**
 * Build searchable place records for all 104 real Lisbon Metro & CP Urbanos stations.
 */
export function getAllTransitStationPlaces() {
  if (cachedStationPlaces) return cachedStationPlaces;
  const { stations, lines } = LISBON_TRANSIT_GRAPH;

  cachedStationPlaces = Object.values(stations)
    .map((st) => {
      const lineDefs = st.lines.map((lid) => lines[lid]).filter(Boolean);
      const uniqueNames = [...new Set(lineDefs.map((l) => l.shortName))];
      const uniqueColors = [...new Set(lineDefs.map((l) => l.color))];
      const agencyLabel = st.agency === 'metro' ? 'Metro' : 'CP Rail';
      return {
        id: `station-${st.id}`,
        name: st.name,
        area: `${agencyLabel} · ${uniqueNames.join(' / ')}`,
        lat: st.lat,
        lng: st.lng,
        agency: st.agency,
        metroLine: uniqueNames.join(' / '),
        stationName: st.name,
        lineColors: uniqueColors,
        isTransitStation: true
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'pt'));

  return cachedStationPlaces;
}

export function getPlaceById(placeId, customPlaces = {}) {
  if (customPlaces && customPlaces[placeId]) {
    return customPlaces[placeId];
  }
  const hub = LISBON_PLACES.find((place) => place.id === placeId);
  if (hub) return hub;

  if (typeof placeId === 'string' && placeId.startsWith('station-')) {
    const station = getAllTransitStationPlaces().find((st) => st.id === placeId);
    if (station) return station;
  }

  return LISBON_PLACES[0];
}

export function findNearestPlace(lat, lng) {
  let closest = LISBON_PLACES[0];
  let bestScore = Infinity;

  for (const place of LISBON_PLACES) {
    const dLat = place.lat - lat;
    const dLng = place.lng - lng;
    const score = dLat * dLat + dLng * dLng;
    if (score < bestScore) {
      bestScore = score;
      closest = place;
    }
  }
  return closest;
}

/**
 * Search curated hubs and all 104 real Metro/CP stations (accent-insensitive).
 * Ephemeral autocomplete candidates in customPlaces are intentionally excluded so
 * unchosen search results never linger in the planner or on the map.
 */
export function searchLocalPlaces(rawQuery, _customPlaces = {}, excludeId = null) {
  const normQuery = normalizeSearchText(rawQuery);
  const allStations = getAllTransitStationPlaces();

  // When query is empty, show curated hubs cleanly without dumping 104 stations
  const pool = normQuery ? [...LISBON_PLACES, ...allStations] : [...LISBON_PLACES];

  const seenKeys = new Set();
  const matches = [];

  for (const place of pool) {
    if (!place || place.id === excludeId) continue;

    if (normQuery) {
      const hay = normalizeSearchText(`${place.name} ${place.area || ''} ${place.metroLine || ''}`);
      if (!hay.includes(normQuery)) continue;
    }

    const dedupeKey = `${normalizeSearchText(place.name)}|${place.agency || 'hub'}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    matches.push(place);
  }

  // Prefer exact prefix matches on name first
  if (normQuery) {
    matches.sort((a, b) => {
      const aStarts = normalizeSearchText(a.name).startsWith(normQuery) ? 0 : 1;
      const bStarts = normalizeSearchText(b.name).startsWith(normQuery) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.name.localeCompare(b.name, 'pt');
    });
  }

  return matches.slice(0, normQuery ? 12 : 14);
}

/**
 * Enrich an arbitrary lat/lng (dropped pin, station tap, or geocoded address)
 * with the closest real Metro/CP station from the full Lisbon transit network.
 */
export function buildCustomPlace({ id, name, area, lat, lng }) {
  const nearestLandmark = findNearestPlace(lat, lng);
  const nearestStation = getNearestTransitStationMeta(lat, lng);
  return {
    id,
    name,
    area: area || (nearestStation ? `Near ${nearestStation.name}` : `Near ${nearestLandmark.name}`),
    lat,
    lng,
    metroLine: nearestStation?.lineSummary || nearestLandmark.metroLine,
    stationName: nearestStation?.name || nearestLandmark.stationName,
    streetCorridor: nearestLandmark.streetCorridor,
    isCustom: true
  };
}
