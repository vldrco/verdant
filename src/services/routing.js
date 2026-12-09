import { getPlaceById } from '../data/lisbon.js';
import { planPublicTransitRoute } from './transitRouter.js';

const CAR_CO2_PER_KM = 0.2;
const RAIL_CO2_PER_KM = 0.04;

/**
 * Great-circle Haversine distance in kilometers.
 */
export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadiusKm * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Format a real local clock time offset by `minutesToAdd` from `baseDate`.
 */
export function formatArrivalFromNow(minutesToAdd, baseDate = new Date()) {
  const arrival = new Date(baseDate.getTime() + Math.round(minutesToAdd) * 60 * 1000);
  const hh = String(arrival.getHours()).padStart(2, '0');
  const mm = String(arrival.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatClockNow(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatDuration(minutes) {
  const safeMin = Math.max(1, Math.round(minutes));
  if (safeMin < 60) return `${safeMin} min`;
  const hrs = Math.floor(safeMin / 60);
  const rem = safeMin % 60;
  return rem === 0 ? `${hrs} h` : `${hrs} h ${rem}`;
}

export function formatCurrency(eur) {
  if (eur === 0) return '€0';
  return Number.isInteger(eur) ? `€${eur}` : `€${eur.toFixed(2)}`;
}

export function formatCo2(kg) {
  const rounded = Math.round(kg * 100) / 100;
  if (rounded === 0) return '0 kg CO₂e';
  const clean = Number(rounded.toFixed(2));
  return `${clean} kg CO₂e`;
}

/**
 * Estimate urban distance between two Lisbon coordinates when street routing hasn't loaded yet.
 */
export function computeRouteDistanceKm(origin, destination) {
  if (origin.id === destination.id) return 0.5;
  const straightKm = haversineKm(origin.lat, origin.lng, destination.lat, destination.lng);
  return Math.max(0.4, Math.round(straightKm * 1.26 * 10) / 10);
}

/**
 * Fallback smooth polyline between origin and destination before OSRM geometry loads.
 */
export function buildRoutePolyline(origin, destination, modeId) {
  const latDiff = destination.lat - origin.lat;
  const lngDiff = destination.lng - origin.lng;

  const offsetFactor =
    modeId === 'walk' ? 0.08 : modeId === 'bike' ? -0.1 : modeId === 'car' ? 0.16 : -0.05;

  const mid1 = [
    origin.lat + latDiff * 0.34 + lngDiff * offsetFactor * 0.4,
    origin.lng + lngDiff * 0.34 - latDiff * offsetFactor * 0.5
  ];
  const mid2 = [
    origin.lat + latDiff * 0.68 - lngDiff * offsetFactor * 0.25,
    origin.lng + lngDiff * 0.68 + latDiff * offsetFactor * 0.35
  ];

  return [
    [origin.lat, origin.lng],
    mid1,
    mid2,
    [destination.lat, destination.lng]
  ];
}

/**
 * Project a live GPS position onto a polyline to estimate fractional completion [0, 1].
 */
export function estimateProgressFromCoordinates(origin, destination, currentLat, currentLng) {
  const totalKm = Math.max(0.1, haversineKm(origin.lat, origin.lng, destination.lat, destination.lng));
  const remainingKm = haversineKm(currentLat, currentLng, destination.lat, destination.lng);
  const progress = 1 - remainingKm / totalKm;
  return {
    remainingKm: Math.round(remainingKm * 100) / 100,
    progressFraction: Math.min(1, Math.max(0.05, progress))
  };
}

/**
 * Compute emissions, fare, duration, and points for all 4 transport modes.
 */
export function computeRouteOptions(originInput, destinationInput, baseDate = new Date()) {
  const origin = typeof originInput === 'object' ? originInput : getPlaceById(originInput);
  const destination =
    typeof destinationInput === 'object' ? destinationInput : getPlaceById(destinationInput);

  const distanceKm = computeRouteDistanceKm(origin, destination);
  const carBaselineCo2 = Math.round(distanceKm * CAR_CO2_PER_KM * 100) / 100;

  const walkMin = Math.max(6, Math.round((distanceKm / 4.5) * 60));
  const walkPoints = Math.min(280, Math.round(35 + distanceKm * 38));

  const bikeMin = Math.max(4, Math.round((distanceKm / 12.5) * 60));
  const bikePoints = Math.min(280, Math.round(35 + distanceKm * 38));

  const transitPlan = planPublicTransitRoute(origin, destination);
  const railMin = transitPlan ? transitPlan.durationMin : Math.max(9, Math.round((distanceKm / 15) * 60) + 8);
  const railDistanceKm = transitPlan ? transitPlan.distanceKm : distanceKm;
  const railCo2 = transitPlan ? transitPlan.co2Kg : Math.round(distanceKm * RAIL_CO2_PER_KM * 100) / 100;
  const railSaved = transitPlan
    ? transitPlan.co2SavedKg
    : Math.max(0, Math.round((carBaselineCo2 - railCo2) * 100) / 100);
  const railCost = transitPlan ? transitPlan.costEur : distanceKm > 6 ? 2.4 : 1.85;
  const railPoints = transitPlan ? transitPlan.points : Math.min(220, Math.round(25 + distanceKm * 28));

  const carMin = Math.max(5, Math.round((distanceKm / 21) * 60) + 3);
  const carCost = Math.round((2.5 + distanceKm * 0.5) * 100) / 100;

  return {
    origin,
    destination,
    distanceKm,
    carBaselineCo2,
    departureLabel: formatClockNow(baseDate),
    modes: {
      walk: {
        id: 'walk',
        label: 'Walk',
        kicker: 'GREENEST OPTION',
        routeTitle: `Walk · ${formatDuration(walkMin)}`,
        distanceKm,
        costEur: 0,
        costSummary: '€0 · Free',
        costCaption: 'Free',
        durationMin: walkMin,
        durationLabel: formatDuration(walkMin),
        co2Kg: 0,
        co2SavedKg: carBaselineCo2,
        points: walkPoints,
        arrivalTime: formatArrivalFromNow(walkMin, baseDate),
        steps: [
          { label: `Start from ${origin.name}`, duration: `${Math.max(2, Math.round(walkMin * 0.12))} min`, highlighted: false },
          { label: `Walk via ${origin.streetCorridor || 'local streets'}`, duration: `${Math.max(3, Math.round(walkMin * 0.75))} min`, highlighted: true },
          { label: `Arrive at ${destination.name}`, duration: `${Math.max(1, Math.round(walkMin * 0.13))} min`, highlighted: false }
        ],
        polyline: buildRoutePolyline(origin, destination, 'walk'),
        isStreetSnapped: false
      },

      bike: {
        id: 'bike',
        label: 'Bike',
        kicker: 'ZERO OPERATIONAL EMISSIONS',
        routeTitle: `Bike · ${formatDuration(bikeMin)}`,
        distanceKm,
        costEur: 0,
        costSummary: '€0 · Own bike',
        costCaption: 'Own bike',
        durationMin: bikeMin,
        durationLabel: formatDuration(bikeMin),
        co2Kg: 0,
        co2SavedKg: carBaselineCo2,
        points: bikePoints,
        arrivalTime: formatArrivalFromNow(bikeMin, baseDate),
        steps: [
          { label: `Leave ${origin.name}`, duration: '2 min', highlighted: false },
          { label: `Cycle via ${destination.streetCorridor || 'cycleway'}`, duration: `${Math.max(2, bikeMin - 4)} min`, highlighted: true },
          { label: `Arrive at ${destination.name}`, duration: '2 min', highlighted: false }
        ],
        polyline: buildRoutePolyline(origin, destination, 'bike'),
        isStreetSnapped: false
      },

      rail: {
        id: 'rail',
        label: 'Public transport',
        kicker: transitPlan ? transitPlan.kicker : 'METRO + WALK',
        routeTitle: transitPlan ? transitPlan.routeTitle : `Public transport · ${formatDuration(railMin)}`,
        distanceKm: railDistanceKm,
        costEur: railCost,
        costSummary: transitPlan ? transitPlan.costSummary : `${formatCurrency(railCost)} · Ticket`,
        costCaption: transitPlan ? transitPlan.costCaption : 'Ticket · estimated',
        durationMin: railMin,
        durationLabel: formatDuration(railMin),
        co2Kg: railCo2,
        co2SavedKg: railSaved,
        points: railPoints,
        arrivalTime: formatArrivalFromNow(railMin, baseDate),
        legs: transitPlan ? transitPlan.legs : null,
        lineBadges: transitPlan ? transitPlan.lineBadges : [],
        transfersCount: transitPlan ? transitPlan.transfersCount : 0,
        steps: transitPlan
          ? transitPlan.steps
          : [
              { label: `Walk to ${origin.stationName || 'nearest station'}`, duration: '3 min', highlighted: false },
              { label: `Transit toward ${destination.name}`, duration: `${Math.max(4, railMin - 9)} min`, highlighted: true },
              { label: `Walk to ${destination.name}`, duration: '6 min', highlighted: false }
            ],
        polyline: transitPlan ? transitPlan.polyline : buildRoutePolyline(origin, destination, 'rail'),
        isStreetSnapped: false
      },

      car: {
        id: 'car',
        label: 'Car',
        kicker: 'SOLO-CAR BASELINE',
        routeTitle: `Drive alone · ${formatDuration(carMin)}`,
        distanceKm,
        costEur: carCost,
        costSummary: `${formatCurrency(carCost)} · Fuel + parking`,
        costCaption: 'Fuel + parking',
        durationMin: carMin,
        durationLabel: formatDuration(carMin),
        co2Kg: carBaselineCo2,
        co2SavedKg: 0,
        points: 0,
        arrivalTime: formatArrivalFromNow(carMin, baseDate),
        steps: [
          { label: `Depart ${origin.name}`, duration: 'Start', highlighted: false },
          { label: `Drive toward ${destination.name}`, duration: `${carMin} min`, highlighted: true },
          { label: `Park near ${destination.name}`, duration: 'Included', highlighted: false }
        ],
        polyline: buildRoutePolyline(origin, destination, 'car'),
        isStreetSnapped: false
      }
    }
  };
}

/**
 * Enrich a road mode option (walk, bike, car) in place with real street geometry,
 * distance, duration, and turn-by-turn steps from OSRM.
 * Public transport ('rail') uses exact GTFS rail legs and never overwrites them with highway roads.
 */
export function applyStreetRouteData(plan, modeId, osrmPayload) {
  if (modeId === 'rail') return false;
  const mode = plan?.modes?.[modeId];
  if (!mode || !osrmPayload || osrmPayload.source !== 'osrm' || !Array.isArray(osrmPayload.coordinates)) {
    return false;
  }

  mode.polyline = osrmPayload.coordinates;
  mode.isStreetSnapped = true;

  if (typeof osrmPayload.distanceKm === 'number' && osrmPayload.distanceKm > 0) {
    mode.distanceKm = osrmPayload.distanceKm;
    const carBaseline = Math.round(osrmPayload.distanceKm * CAR_CO2_PER_KM * 100) / 100;
    if (modeId === 'walk' || modeId === 'bike') {
      mode.co2SavedKg = carBaseline;
      mode.points = Math.min(280, Math.round(35 + osrmPayload.distanceKm * 38));
    } else if (modeId === 'car') {
      mode.co2Kg = carBaseline;
      mode.costEur = Math.round((2.5 + osrmPayload.distanceKm * 0.5) * 100) / 100;
      mode.costSummary = `${formatCurrency(mode.costEur)} · Fuel + parking`;
    }
  }

  if (typeof osrmPayload.durationMin === 'number' && osrmPayload.durationMin > 0) {
    mode.durationMin = osrmPayload.durationMin;
    mode.durationLabel = formatDuration(osrmPayload.durationMin);
    mode.routeTitle = `${mode.label === 'Car' ? 'Drive alone' : mode.label} · ${mode.durationLabel}`;
    mode.arrivalTime = formatArrivalFromNow(osrmPayload.durationMin);
  }

  if (Array.isArray(osrmPayload.steps) && osrmPayload.steps.length >= 2) {
    mode.steps = osrmPayload.steps;
  }

  return true;
}

/**
 * Rebuild a transit mode's flattened polyline after snapping any walking/transfer leg to street geometry.
 */
export function rebuildTransitPolylineFromLegs(mode) {
  if (!mode || !Array.isArray(mode.legs)) return;
  const merged = [];
  for (const leg of mode.legs) {
    for (const pt of leg.coordinates || []) {
      const prev = merged[merged.length - 1];
      if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) {
        merged.push(pt);
      }
    }
  }
  if (merged.length >= 2) {
    mode.polyline = merged;
  }
}

/**
 * Dynamically build a transit check-in trip between any two Lisbon hubs using the real GTFS router.
 */
export function buildTransitCheckInTrip(originStationId, destStationId, baseDate = new Date()) {
  const origin = getPlaceById(originStationId);
  const destination = getPlaceById(destStationId);
  const transitPlan = planPublicTransitRoute(origin, destination);
  const distanceKm = transitPlan ? transitPlan.distanceKm : computeRouteDistanceKm(origin, destination);
  const durationMin = transitPlan ? transitPlan.durationMin : Math.max(7, Math.round((distanceKm / 18) * 60) + 4);
  const carBaseline = Math.round(computeRouteDistanceKm(origin, destination) * CAR_CO2_PER_KM * 100) / 100;
  const co2Kg = transitPlan ? transitPlan.co2Kg : Math.round(distanceKm * RAIL_CO2_PER_KM * 100) / 100;
  const co2SavedKg = transitPlan
    ? transitPlan.co2SavedKg
    : Math.max(0, Math.round((carBaseline - co2Kg) * 100) / 100);
  const costEur = transitPlan ? transitPlan.costEur : distanceKm > 6 ? 2.4 : 1.85;
  const points = transitPlan ? transitPlan.points : Math.min(220, Math.round(25 + distanceKm * 28));

  return {
    origin,
    destination,
    distanceKm,
    startedVia: 'gate',
    mode: {
      id: 'metro',
      label: transitPlan ? transitPlan.modeSummary : 'Metro',
      costEur,
      costCaption: transitPlan ? transitPlan.costCaption : 'Transit ticket',
      durationMin,
      durationLabel: formatDuration(durationMin),
      co2Kg,
      co2SavedKg,
      points,
      arrivalTime: formatArrivalFromNow(durationMin, baseDate),
      legs: transitPlan ? transitPlan.legs : null,
      lineBadges: transitPlan ? transitPlan.lineBadges : [],
      steps: transitPlan
        ? transitPlan.steps
        : [
            { label: `Board at ${origin.stationName || origin.name}`, duration: '2 min', highlighted: false },
            { label: `${origin.metroLine || 'Lisbon Metro'} → ${destination.stationName || destination.name}`, duration: `${Math.max(3, durationMin - 4)} min`, highlighted: true },
            { label: `Exit at ${destination.stationName || destination.name}`, duration: '2 min', highlighted: false }
          ],
      polyline: transitPlan ? transitPlan.polyline : buildRoutePolyline(origin, destination, 'rail'),
      isStreetSnapped: false
    }
  };
}
