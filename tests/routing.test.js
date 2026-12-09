import { describe, expect, it } from 'bun:test';
import {
  buildCustomPlace,
  findNearestPlace,
  getAllTransitStationPlaces,
  searchLocalPlaces
} from '../src/data/lisbon.js';
import {
  formatNominatimItem,
  formatPhotonFeature,
  normalizePortuguesePostalCode
} from '../src/services/geocoding.js';
import { LISBON_TRANSIT } from '../src/data/lisbonTransit.js';
import { interpolatePolyline } from '../src/components/mapWidget.js';
import { renderVoucherQrSvg } from '../src/components/qrCode.js';
import {
  applyStreetRouteData,
  buildTransitCheckInTrip,
  computeRouteDistanceKm,
  computeRouteOptions,
  estimateProgressFromCoordinates,
  formatArrivalFromNow,
  formatCo2,
  formatCurrency,
  formatDuration
} from '../src/services/routing.js';

describe('Routing Engine & Helpers', () => {
  it('computes dynamic distances, emissions, and real clock arrivals', () => {
    const fixedClock = new Date(2026, 11, 8, 14, 15, 0);
    const plan = computeRouteOptions('alameda', 'praca-comercio', fixedClock);

    expect(plan.departureLabel).toBe('14:15');
    expect(plan.distanceKm).toBeGreaterThan(2.5);
    expect(plan.modes.walk.co2Kg).toBe(0);
    expect(plan.modes.walk.points).toBeGreaterThan(0);
    expect(plan.modes.car.points).toBe(0);
    expect(plan.modes.car.co2SavedKg).toBe(0);
    expect(plan.modes.walk.arrivalTime).toBe(formatArrivalFromNow(plan.modes.walk.durationMin, fixedClock));
  });

  it('keeps reverse distances symmetric across Lisbon pairs', () => {
    const forward = computeRouteOptions('cais-sodre', 'parque-nacoes');
    const reverse = computeRouteOptions('parque-nacoes', 'cais-sodre');
    expect(forward.distanceKm).toBe(reverse.distanceKm);
  });

  it('applies OSRM street geometry, duration, and turn-by-turn steps cleanly', () => {
    const plan = computeRouteOptions('alameda', 'belem');
    const applied = applyStreetRouteData(plan, 'bike', {
      source: 'osrm',
      coordinates: [
        [38.7372, -9.1338],
        [38.72, -9.16],
        [38.6956, -9.2064]
      ],
      distanceKm: 9.4,
      durationMin: 31,
      steps: [
        { label: 'Start on Av. Almirante Reis', duration: '4 min', highlighted: false },
        { label: 'Continue on Av. 24 de Julho', duration: '24 min', highlighted: true },
        { label: 'Arrive at destination', duration: 'Arrival', highlighted: false }
      ]
    });

    expect(applied).toBe(true);
    expect(plan.modes.bike.isStreetSnapped).toBe(true);
    expect(plan.modes.bike.distanceKm).toBe(9.4);
    expect(plan.modes.bike.durationMin).toBe(31);
    expect(plan.modes.bike.steps[1].label).toContain('Av. 24 de Julho');
  });

  it('builds a dynamic station check-in trip between any two Lisbon stations', () => {
    const trip = buildTransitCheckInTrip('alameda', 'parque-nacoes');
    expect(trip.startedVia).toBe('gate');
    expect(trip.mode.id).toBe('metro');
    expect(trip.mode.points).toBeGreaterThan(0);
    expect(trip.mode.co2SavedKg).toBeGreaterThan(0);
  });

  it('builds custom places from arbitrary coordinates and estimates live GPS progress', () => {
    const nearest = findNearestPlace(38.696, -9.205);
    expect(nearest.id).toBe('belem');

    const dropped = buildCustomPlace({
      id: 'dropped-pin',
      name: 'Pinned location',
      lat: 38.696,
      lng: -9.205
    });
    expect(dropped.stationName).toBe('Belém');

    const progress = estimateProgressFromCoordinates(
      { lat: 38.7372, lng: -9.1338 },
      { lat: 38.7075, lng: -9.1365 },
      38.722,
      -9.135
    );
    expect(progress.progressFraction).toBeGreaterThan(0.4);
    expect(progress.progressFraction).toBeLessThan(0.6);
  });

  it('interpolates polylines by cumulative arc length and renders QR SVGs', () => {
    const line = [
      [38.7, -9.14],
      [38.71, -9.14],
      [38.74, -9.14]
    ];
    const mid = interpolatePolyline(line, 0.5);
    expect(mid[0]).toBeCloseTo(38.72, 4);

    const qr = renderVoucherQrSvg('VRD-ABCD-1234');
    expect(qr).toContain('<svg');
    expect(qr).toContain('<rect');
  });

  it('formats durations, currencies, CO2, and identical endpoints cleanly', () => {
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(90)).toBe('1 h 30');
    expect(formatCurrency(0)).toBe('€0');
    expect(formatCurrency(1.85)).toBe('€1.85');
    expect(formatCo2(0)).toBe('0 kg CO₂e');
    expect(
      computeRouteDistanceKm(
        { id: 'a', lat: 38.73, lng: -9.13 },
        { id: 'a', lat: 38.73, lng: -9.13 }
      )
    ).toBe(0.5);
  });

  it('includes all 4 Lisbon Metro lines, CP suburban rail corridors, and interchange hubs', () => {
    const metroLines = LISBON_TRANSIT.lines.filter((l) => l.kind === 'metro');
    const railLines = LISBON_TRANSIT.lines.filter((l) => l.kind === 'rail');
    expect(metroLines).toHaveLength(4);
    expect(railLines.length).toBeGreaterThanOrEqual(4);
    expect(LISBON_TRANSIT.stations.length).toBeGreaterThanOrEqual(80);

    const alameda = LISBON_TRANSIT.stations.find((s) => s.name === 'Alameda');
    expect(alameda).toBeDefined();
    expect(alameda.isInterchange).toBe(true);
    expect(alameda.lines).toContain('Linha Verde');
    expect(alameda.lines).toContain('Linha Vermelha');

    const cais = LISBON_TRANSIT.stations.find((s) => s.name === 'Cais do Sodré');
    expect(cais).toBeDefined();
    expect(cais.isInterchange).toBe(true);
  });

  it('routes Alameda to Monte Abraao via real Metro Verde + CP Linha de Sintra (never Belem)', () => {
    const monteAbraao = buildCustomPlace({
      id: 'station-monte-abraao',
      name: 'Monte Abraão',
      lat: 38.755426,
      lng: -9.265351
    });
    expect(monteAbraao.stationName).toBe('Monte Abraão');
    expect(monteAbraao.metroLine).toContain('CP Sintra');

    const plan = computeRouteOptions('alameda', monteAbraao);
    const rail = plan.modes.rail;

    expect(rail.kicker).toBe('METRO + CP RAIL');
    expect(rail.durationMin).toBeGreaterThanOrEqual(25);
    expect(rail.durationMin).toBeLessThanOrEqual(45);
    expect(rail.costEur).toBe(3.7);
    expect(rail.legs.some((l) => l.shortName === 'Verde')).toBe(true);
    expect(rail.legs.some((l) => l.shortName === 'CP Sintra')).toBe(true);
    expect(rail.steps.some((s) => s.label.includes('Belém'))).toBe(false);
    expect(rail.steps.some((s) => s.label.includes('Monte Abraão'))).toBe(true);

    // Ensure OSRM road geometry never overwrites rail transit legs
    const overwritten = applyStreetRouteData(plan, 'rail', {
      source: 'osrm',
      coordinates: [[38.73, -9.13], [38.75, -9.26]],
      distanceKm: 15
    });
    expect(overwritten).toBe(false);
  });

  it('computes accurate direct and multi-leg Lisbon transit routes across Metro and CP lines', () => {
    // 1. Alameda -> Parque das Nacoes (direct Metro Vermelha to Oriente)
    const toOriente = computeRouteOptions('alameda', 'parque-nacoes').modes.rail;
    expect(toOriente.transfersCount).toBe(0);
    expect(toOriente.legs.some((l) => l.shortName === 'Vermelha')).toBe(true);
    expect(toOriente.costEur).toBe(1.85);

    // 2. Alameda -> Belem (Metro Verde -> Cais do Sodre -> CP Linha de Cascais -> Belem)
    const toBelem = computeRouteOptions('alameda', 'belem').modes.rail;
    expect(toBelem.legs.some((l) => l.shortName === 'Verde')).toBe(true);
    expect(toBelem.legs.some((l) => l.shortName === 'CP Cascais')).toBe(true);
    expect(toBelem.costEur).toBe(3.7);

    // 3. Marques de Pombal -> Reboleira (direct Metro Azul)
    const reboleira = buildCustomPlace({
      id: 'station-reboleira',
      name: 'Reboleira',
      lat: 38.75221,
      lng: -9.22414
    });
    const toReboleira = computeRouteOptions('marques-pombal', reboleira).modes.rail;
    expect(toReboleira.transfersCount).toBe(0);
    expect(toReboleira.legs.some((l) => l.shortName === 'Azul')).toBe(true);
  });

  it('normalizes Portuguese postal codes, formats street house numbers, and searches all 104 stations accent-insensitively', () => {
    expect(normalizePortuguesePostalCode('2745-761')).toBe('2745-761');
    expect(normalizePortuguesePostalCode('2745 761')).toBe('2745-761');
    expect(normalizePortuguesePostalCode('2745761')).toBe('2745-761');
    expect(normalizePortuguesePostalCode('1000')).toBe('1000');
    expect(normalizePortuguesePostalCode('Rua Espirito Santo 19')).toBeNull();

    const photonStreet = formatPhotonFeature({
      properties: {
        osm_id: 123,
        street: 'Rua do Espírito Santo',
        housenumber: '19',
        postcode: '2675-346',
        city: 'Odivelas'
      },
      geometry: { coordinates: [-9.1812, 38.7911] }
    });
    expect(photonStreet.name).toBe('Rua do Espírito Santo 19');
    expect(photonStreet.area).toBe('Odivelas · 2675-346');

    const nomStreet = formatNominatimItem({
      place_id: 456,
      name: '',
      display_name: '19, Rua do Espírito Santo, Odivelas, 2675-346',
      lat: '38.7911',
      lon: '-9.1812',
      address: {
        road: 'Rua do Espírito Santo',
        house_number: '19',
        town: 'Odivelas',
        postcode: '2675-346'
      }
    });
    expect(nomStreet.name).toBe('Rua do Espírito Santo 19');
    expect(nomStreet.area).toBe('Odivelas · 2675-346');

    expect(getAllTransitStationPlaces().length).toBeGreaterThanOrEqual(100);
    const abraaoMatches = searchLocalPlaces('monte abraao');
    expect(abraaoMatches.some((p) => p.name === 'Monte Abraão')).toBe(true);
    const saoSebMatches = searchLocalPlaces('sao sebastiao');
    expect(saoSebMatches.some((p) => p.name === 'São Sebastião')).toBe(true);
  });
});
