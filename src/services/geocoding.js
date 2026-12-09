/**
 * Three-tier Lisbon & Portugal geocoding + reverse geocoding module:
 *  1. Official Portuguese CTT postal codes via geoapi.pt (4-digit & 7-digit CP)
 *  2. Fuzzy, accent-insensitive street & POI autocomplete via Photon (Komoot/OSM)
 *  3. Nominatim (countrycodes=pt) fallback without overly restrictive city suffixes
 */

const LISBON_LAT = 38.7223;
const LISBON_LNG = -9.1393;
// Greater Lisbon metropolitan bounding box: Cascais/Sintra to Setubal/Vila Franca
const PHOTON_BBOX = '-9.52,38.48,-8.82,39.05'; // minLon,minLat,maxLon,maxLat
const NOMINATIM_VIEWBOX = '-9.52,39.05,-8.82,38.48'; // left,top,right,bottom

export function normalizePortuguesePostalCode(raw) {
  const cleaned = String(raw || '').trim();
  const sevenMatch = cleaned.match(/^(\d{4})[-\s]?(\d{3})$/);
  if (sevenMatch) return `${sevenMatch[1]}-${sevenMatch[2]}`;
  const fourMatch = cleaned.match(/^(\d{4})$/);
  if (fourMatch) return fourMatch[1];
  return null;
}

function dedupePlaces(places) {
  const seen = new Set();
  const out = [];
  for (const place of places) {
    if (!place || Number.isNaN(place.lat) || Number.isNaN(place.lng)) continue;
    const key = `${place.name.toLowerCase()}|${place.area.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(place);
  }
  return out;
}

export function formatPhotonFeature(feature, idx = 0) {
  const props = feature?.properties || {};
  const coords = feature?.geometry?.coordinates || [];
  const lng = Number(coords[0]);
  const lat = Number(coords[1]);
  if (Number.isNaN(lat) || Number.isNaN(lng)) return null;

  const streetWithNumber = props.street
    ? props.housenumber
      ? `${props.street} ${props.housenumber}`
      : props.street
    : '';

  const primaryName =
    (props.name && props.street && props.housenumber
      ? `${props.name} (${streetWithNumber})`
      : props.name || streetWithNumber || props.postcode || props.district || props.city) || '';

  if (!primaryName) return null;

  const locality = props.district || props.city || props.county || props.state || '';
  const areaParts = [];
  if (props.name && streetWithNumber && !primaryName.includes(streetWithNumber)) {
    areaParts.push(streetWithNumber);
  }
  if (locality && locality.toLowerCase() !== primaryName.toLowerCase()) {
    areaParts.push(locality);
  }
  if (props.postcode && !primaryName.includes(props.postcode)) {
    areaParts.push(props.postcode);
  }

  return {
    id: `geo-p-${props.osm_id || idx}-${Math.round(lat * 10000)}`,
    name: primaryName.trim(),
    area: areaParts.length > 0 ? areaParts.join(' · ') : 'Greater Lisbon, Portugal',
    lat,
    lng,
    isGeocoded: true
  };
}

export function formatNominatimItem(item) {
  const lat = Number(item?.lat);
  const lng = Number(item?.lon);
  if (Number.isNaN(lat) || Number.isNaN(lng)) return null;

  const addr = item?.address || {};
  const roadWithNumber = addr.road
    ? addr.house_number
      ? `${addr.road} ${addr.house_number}`
      : addr.road
    : '';

  const rawName = (item.name || '').trim();
  const primaryName =
    rawName ||
    roadWithNumber ||
    addr.postcode ||
    (item.display_name || '').split(',')[0].trim();

  if (!primaryName) return null;

  const locality =
    addr.suburb || addr.neighbourhood || addr.city_district || addr.town || addr.city || addr.municipality || '';
  const areaParts = [];
  if (rawName && roadWithNumber && !rawName.includes(addr.road)) {
    areaParts.push(roadWithNumber);
  }
  if (locality && locality.toLowerCase() !== primaryName.toLowerCase()) {
    areaParts.push(locality);
  }
  if (addr.postcode && !primaryName.includes(addr.postcode)) {
    areaParts.push(addr.postcode);
  }

  return {
    id: `geo-n-${item.place_id || Math.round(lat * 10000)}`,
    name: primaryName,
    area: areaParts.length > 0 ? areaParts.join(' · ') : 'Portugal',
    lat,
    lng,
    isGeocoded: true
  };
}

async function lookupPortuguesePostalCode(postalCode) {
  try {
    const res = await fetch(`https://json.geoapi.pt/cp/${encodeURIComponent(postalCode)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'VerdantMobilityApp/1.0' },
      signal: AbortSignal.timeout(2800)
    });
    if (!res.ok) return [];
    const data = await res.json();
    if (!data || data.erro) return [];

    let lat = NaN;
    let lng = NaN;
    const centerCandidate = Array.isArray(data.centro)
      ? data.centro
      : Array.isArray(data.centroide)
        ? data.centroide
        : Array.isArray(data.pontos) && Array.isArray(data.pontos[0]?.coordenadas)
          ? data.pontos[0].coordenadas
          : null;

    if (centerCandidate && centerCandidate.length >= 2) {
      lat = Number(centerCandidate[0]);
      lng = Number(centerCandidate[1]);
    }
    if (Number.isNaN(lat) || Number.isNaN(lng)) return [];

    const cpLabel = data.CP || postalCode;
    const locality = data.Localidade || data['Designação Postal'] || '';
    const concelho = data.Concelho || '';
    const areaParts = [locality, concelho, cpLabel].filter(
      (part, idx, arr) => part && arr.findIndex((p) => p.toLowerCase() === part.toLowerCase()) === idx
    );

    const results = [];
    const partes = Array.isArray(data.partes) ? data.partes : [];
    const seenStreets = new Set();

    for (let i = 0; i < Math.min(partes.length, 4); i += 1) {
      const arteria = String(partes[i]?.['Artéria'] || '').trim();
      if (!arteria || seenStreets.has(arteria.toLowerCase())) continue;
      seenStreets.add(arteria.toLowerCase());
      const troco = String(partes[i]?.['Troço'] || '').trim();
      results.push({
        id: `geo-cp-${cpLabel}-${i}`,
        name: arteria,
        area: [troco, ...areaParts].filter(Boolean).join(' · '),
        lat,
        lng,
        isGeocoded: true
      });
    }

    if (results.length === 0) {
      results.push({
        id: `geo-cp-${cpLabel}`,
        name: locality ? `${cpLabel} · ${locality}` : cpLabel,
        area: [concelho, data.Distrito].filter(Boolean).join(' · ') || 'Portugal',
        lat,
        lng,
        isGeocoded: true
      });
    }

    return results;
  } catch {
    return [];
  }
}

async function searchPhoton(query, limit = 6) {
  try {
    const params = new URLSearchParams({
      q: query,
      lat: String(LISBON_LAT),
      lon: String(LISBON_LNG),
      bbox: PHOTON_BBOX,
      limit: String(limit)
    });
    const res = await fetch(`https://photon.komoot.io/api/?${params.toString()}`, {
      headers: { 'User-Agent': 'VerdantMobilityApp/1.0' },
      signal: AbortSignal.timeout(2800)
    });
    if (!res.ok) return [];
    const data = await res.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    return dedupePlaces(features.map((f, idx) => formatPhotonFeature(f, idx)).filter(Boolean));
  } catch {
    return [];
  }
}

async function searchNominatim(query, limit = 6) {
  try {
    const params = new URLSearchParams({
      q: query,
      countrycodes: 'pt',
      format: 'jsonv2',
      addressdetails: '1',
      viewbox: NOMINATIM_VIEWBOX,
      bounded: '1',
      limit: String(limit)
    });
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: { 'User-Agent': 'VerdantMobilityApp/1.0 (+https://verdant.local)' },
      signal: AbortSignal.timeout(3000)
    });
    if (!res.ok) return [];
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];
    return dedupePlaces(raw.map((item) => formatNominatimItem(item)).filter(Boolean));
  } catch {
    return [];
  }
}

/**
 * Forward geocode a Portuguese postal code, street + house number, or landmark in Greater Lisbon.
 */
export async function geocodeAddress(rawQuery) {
  const query = String(rawQuery || '').trim();
  if (query.length < 2) {
    return { source: 'fallback', results: [] };
  }

  const postalCode = normalizePortuguesePostalCode(query);
  if (postalCode) {
    const cpResults = await lookupPortuguesePostalCode(postalCode);
    if (cpResults.length > 0) {
      return { source: 'geoapi', results: cpResults };
    }
  }

  const photonResults = await searchPhoton(query, 6);
  if (photonResults.length > 0) {
    return { source: 'photon', results: photonResults };
  }

  const nominatimResults = await searchNominatim(query, 6);
  if (nominatimResults.length > 0) {
    return { source: 'nominatim', results: nominatimResults };
  }

  return { source: 'fallback', results: [] };
}

/**
 * Reverse geocode coordinates (dropped map pin or live GPS) to a readable street address.
 */
export async function reverseGeocodeCoords(lat, lng) {
  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    return { source: 'fallback', place: null };
  }

  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lng),
      limit: '1'
    });
    const res = await fetch(`https://photon.komoot.io/reverse?${params.toString()}`, {
      headers: { 'User-Agent': 'VerdantMobilityApp/1.0' },
      signal: AbortSignal.timeout(2500)
    });
    if (res.ok) {
      const data = await res.json();
      const first = Array.isArray(data?.features) ? data.features[0] : null;
      const formatted = first ? formatPhotonFeature(first, 0) : null;
      if (formatted) {
        return { source: 'photon', place: { ...formatted, lat, lng } };
      }
    }
  } catch {
    // Fall through to Nominatim reverse
  }

  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lng),
      format: 'jsonv2',
      addressdetails: '1'
    });
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params.toString()}`, {
      headers: { 'User-Agent': 'VerdantMobilityApp/1.0 (+https://verdant.local)' },
      signal: AbortSignal.timeout(2500)
    });
    if (res.ok) {
      const item = await res.json();
      const formatted = formatNominatimItem(item);
      if (formatted) {
        return { source: 'nominatim', place: { ...formatted, lat, lng } };
      }
    }
  } catch {
    // Ignore fallback
  }

  return { source: 'fallback', place: null };
}
