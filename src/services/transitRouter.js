import { LISBON_TRANSIT_GRAPH } from '../data/lisbonTransitGraph.js';

const WALK_SPEED_M_PER_SEC = 1.25; // 4.5 km/h
const WALK_DETOUR_FACTOR = 1.22;
const BOARDING_FRICTION_SEC = 110;
const RAIL_CO2_PER_KM = 0.04;
const CAR_CO2_PER_KM = 0.2;

function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const r = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDur(minutes) {
  const safeMin = Math.max(1, Math.round(minutes));
  if (safeMin < 60) return `${safeMin} min`;
  const hrs = Math.floor(safeMin / 60);
  const rem = safeMin % 60;
  return rem === 0 ? `${hrs} h` : `${hrs} h ${rem}`;
}

function formatEur(eur) {
  if (eur === 0) return '€0';
  return Number.isInteger(eur) ? `€${eur}` : `€${eur.toFixed(2)}`;
}

// Precompute static adjacency list for the transit graph once at module load
const STATIC_ADJ = buildStaticAdjacency();

function addEdge(adj, from, edge) {
  if (!adj.has(from)) adj.set(from, []);
  adj.get(from).push(edge);
}

function buildStaticAdjacency() {
  const adj = new Map();
  const { stations, lines, transfers, sameStationTransferSec } = LISBON_TRANSIT_GRAPH;

  // 1. In-vehicle edges along each line + boarding/alighting edges at each station
  for (const line of Object.values(lines)) {
    const waitSec = Math.round((line.headwayMin * 60) / 2);

    for (let i = 0; i < line.stops.length; i += 1) {
      const stId = line.stops[i];
      const walkNode = `walk:${stId}`;
      const lineNode = `line:${line.id}:${stId}`;

      // Board line from station concourse
      addEdge(adj, walkNode, {
        to: lineNode,
        kind: 'board',
        lineId: line.id,
        stationId: stId,
        realSec: waitSec,
        costSec: waitSec + BOARDING_FRICTION_SEC
      });

      // Alight from line to station concourse
      addEdge(adj, lineNode, {
        to: walkNode,
        kind: 'alight',
        lineId: line.id,
        stationId: stId,
        realSec: 30,
        costSec: 30
      });

      // Ride consecutive segments in both directions
      if (i < line.stops.length - 1) {
        const nextStId = line.stops[i + 1];
        const nextLineNode = `line:${line.id}:${nextStId}`;
        const segSec = line.segmentSec[i] || 110;

        addEdge(adj, lineNode, {
          to: nextLineNode,
          kind: 'ride',
          lineId: line.id,
          fromStationId: stId,
          toStationId: nextStId,
          dirIndex: 1, // forward toward last stop
          realSec: segSec,
          costSec: segSec
        });

        addEdge(adj, nextLineNode, {
          to: lineNode,
          kind: 'ride',
          lineId: line.id,
          fromStationId: nextStId,
          toStationId: stId,
          dirIndex: -1, // reverse toward first stop
          realSec: segSec,
          costSec: segSec
        });
      }
    }
  }

  // 2. Same-station line transfers (e.g., Alameda Verde <-> Vermelha, Entrecampos CP lines)
  for (const st of Object.values(stations)) {
    if (st.lines.length < 2) continue;
    const baseTransferSec = sameStationTransferSec[st.id] || (st.agency === 'metro' ? 110 : 180);

    for (const lineA of st.lines) {
      for (const lineB of st.lines) {
        if (lineA === lineB) continue;
        const waitB = Math.round((lines[lineB].headwayMin * 60) / 2);
        addEdge(adj, `line:${lineA}:${st.id}`, {
          to: `line:${lineB}:${st.id}`,
          kind: 'internal-transfer',
          fromLineId: lineA,
          toLineId: lineB,
          stationId: st.id,
          transferSec: baseTransferSec,
          realSec: baseTransferSec + waitB,
          costSec: baseTransferSec + waitB + BOARDING_FRICTION_SEC + 40
        });
      }
    }
  }

  // 3. Cross-agency / cross-station walking transfer connectors (Metro <-> CP)
  for (const tr of transfers) {
    addEdge(adj, `walk:${tr.from}`, {
      to: `walk:${tr.to}`,
      kind: 'transfer-walk',
      fromStationId: tr.from,
      toStationId: tr.to,
      walkMeters: tr.walkMeters,
      realSec: tr.walkSec,
      costSec: Math.round(tr.walkSec * 1.15) + 45
    });
    addEdge(adj, `walk:${tr.to}`, {
      to: `walk:${tr.from}`,
      kind: 'transfer-walk',
      fromStationId: tr.to,
      toStationId: tr.from,
      walkMeters: tr.walkMeters,
      realSec: tr.walkSec,
      costSec: Math.round(tr.walkSec * 1.15) + 45
    });
  }

  return adj;
}

/**
 * Find the closest real Metro or CP stations to any coordinate.
 */
export function findNearestTransitStations(lat, lng, { maxRadiusMeters = 2600, maxCount = 6 } = {}) {
  const candidates = [];
  for (const st of Object.values(LISBON_TRANSIT_GRAPH.stations)) {
    const straightMeters = haversineMeters(lat, lng, st.lat, st.lng);
    candidates.push({ station: st, straightMeters });
  }
  candidates.sort((a, b) => a.straightMeters - b.straightMeters);

  const withinRadius = candidates.filter((c) => c.straightMeters <= maxRadiusMeters).slice(0, maxCount);
  if (withinRadius.length > 0) return withinRadius;
  return candidates.slice(0, 2);
}

/**
 * Resolve nearest real transit station metadata for an arbitrary lat/lng.
 */
export function getNearestTransitStationMeta(lat, lng) {
  const nearest = findNearestTransitStations(lat, lng, { maxRadiusMeters: 50000, maxCount: 1 })[0];
  if (!nearest) return null;
  const st = nearest.station;
  const lineNames = st.lines
    .map((lid) => LISBON_TRANSIT_GRAPH.lines[lid]?.shortName)
    .filter(Boolean);
  const uniqueLines = [...new Set(lineNames)];
  return {
    id: st.id,
    name: st.name,
    agency: st.agency,
    distanceMeters: Math.round(nearest.straightMeters),
    lineSummary: uniqueLines.join(' / ')
  };
}

/**
 * Run Dijkstra over the Lisbon Metro + CP network from arbitrary origin to destination.
 */
export function planPublicTransitRoute(origin, destination) {
  const { stations, lines } = LISBON_TRANSIT_GRAPH;

  const accessCandidates = findNearestTransitStations(origin.lat, origin.lng, {
    maxRadiusMeters: 2600,
    maxCount: 6
  });
  const egressCandidates = findNearestTransitStations(destination.lat, destination.lng, {
    maxRadiusMeters: 2600,
    maxCount: 6
  });

  // Build temporary START -> walk and walk -> GOAL edges
  const startEdges = accessCandidates.map(({ station, straightMeters }) => {
    const walkMeters = Math.round(straightMeters * WALK_DETOUR_FACTOR);
    const walkSec = straightMeters < 120 ? 0 : Math.max(60, Math.round(walkMeters / WALK_SPEED_M_PER_SEC));
    return {
      to: `walk:${station.id}`,
      kind: 'access-walk',
      stationId: station.id,
      walkMeters,
      realSec: walkSec,
      costSec: Math.round(walkSec * 1.18)
    };
  });

  const egressByWalkNode = new Map();
  for (const { station, straightMeters } of egressCandidates) {
    const walkMeters = Math.round(straightMeters * WALK_DETOUR_FACTOR);
    const walkSec = straightMeters < 120 ? 0 : Math.max(60, Math.round(walkMeters / WALK_SPEED_M_PER_SEC));
    egressByWalkNode.set(`walk:${station.id}`, {
      to: 'GOAL',
      kind: 'egress-walk',
      stationId: station.id,
      walkMeters,
      realSec: walkSec,
      costSec: Math.round(walkSec * 1.18)
    });
  }

  // Simple priority-queue Dijkstra (graph has ~230 nodes, executes in < 1 ms)
  const distCost = new Map([['START', 0]]);
  const distReal = new Map([['START', 0]]);
  const prev = new Map();
  const visited = new Set();
  const frontier = [{ node: 'START', cost: 0 }];

  while (frontier.length > 0) {
    let bestIdx = 0;
    for (let i = 1; i < frontier.length; i += 1) {
      if (frontier[i].cost < frontier[bestIdx].cost) bestIdx = i;
    }
    const { node } = frontier.splice(bestIdx, 1)[0];
    if (visited.has(node)) continue;
    visited.add(node);
    if (node === 'GOAL') break;

    const currentCost = distCost.get(node);
    const currentReal = distReal.get(node);

    const outgoing = [];
    if (node === 'START') {
      outgoing.push(...startEdges);
    } else {
      const staticEdges = STATIC_ADJ.get(node);
      if (staticEdges) outgoing.push(...staticEdges);
      const egressEdge = egressByWalkNode.get(node);
      if (egressEdge) outgoing.push(egressEdge);
    }

    for (const edge of outgoing) {
      if (visited.has(edge.to)) continue;
      const nextCost = currentCost + edge.costSec;
      const nextReal = currentReal + edge.realSec;
      const bestKnown = distCost.get(edge.to);
      if (bestKnown === undefined || nextCost < bestKnown) {
        distCost.set(edge.to, nextCost);
        distReal.set(edge.to, nextReal);
        prev.set(edge.to, { from: node, edge });
        frontier.push({ node: edge.to, cost: nextCost });
      }
    }
  }

  if (!prev.has('GOAL')) {
    return null;
  }

  // Reconstruct edge sequence
  const edges = [];
  let cursor = 'GOAL';
  while (cursor !== 'START') {
    const step = prev.get(cursor);
    if (!step) return null;
    edges.push(step.edge);
    cursor = step.from;
  }
  edges.reverse();

  // Collapse raw edges into human-readable multi-modal legs
  const legs = [];
  let activeRide = null;

  const flushActiveRide = () => {
    if (!activeRide) return;
    const line = lines[activeRide.lineId];
    const fromSt = stations[activeRide.stopIds[0]];
    const toSt = stations[activeRide.stopIds[activeRide.stopIds.length - 1]];
    const stopsCount = activeRide.stopIds.length - 1;
    const directionName =
      activeRide.dirIndex > 0
        ? stations[line.stops[line.stops.length - 1]].name
        : stations[line.stops[0]].name;

    const coords = activeRide.stopIds.map((sid) => [stations[sid].lat, stations[sid].lng]);
    let trackMeters = 0;
    for (let i = 1; i < coords.length; i += 1) {
      trackMeters += haversineMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    const distanceKm = Math.max(0.3, Math.round((trackMeters / 1000) * 10) / 10);
    const durationMin = Math.max(2, Math.round(activeRide.rideSec / 60));

    legs.push({
      kind: line.agency === 'metro' ? 'metro' : 'rail',
      agency: line.agency,
      lineId: line.id,
      lineName: line.name,
      shortName: line.shortName,
      color: line.color,
      fromStationId: fromSt.id,
      fromName: fromSt.name,
      toStationId: toSt.id,
      toName: toSt.name,
      direction: directionName,
      stopsCount,
      stopNames: activeRide.stopIds.map((sid) => stations[sid].name),
      durationMin,
      durationSec: activeRide.rideSec,
      distanceKm,
      coordinates: coords,
      label: `${fromSt.name} → ${toSt.name}`,
      sublabel: `${stopsCount} ${stopsCount === 1 ? 'stop' : 'stops'} · dir. ${directionName}`
    });
    activeRide = null;
  };

  for (const edge of edges) {
    if (edge.kind === 'ride') {
      if (activeRide && activeRide.lineId === edge.lineId) {
        activeRide.stopIds.push(edge.toStationId);
        activeRide.rideSec += edge.realSec;
      } else {
        flushActiveRide();
        activeRide = {
          lineId: edge.lineId,
          dirIndex: edge.dirIndex,
          stopIds: [edge.fromStationId, edge.toStationId],
          rideSec: edge.realSec
        };
      }
      continue;
    }

    flushActiveRide();

    if (edge.kind === 'access-walk' && edge.realSec > 0) {
      const st = stations[edge.stationId];
      const durMin = Math.max(1, Math.round(edge.realSec / 60));
      legs.push({
        kind: 'walk',
        fromName: origin.name,
        toName: st.name,
        toStationId: st.id,
        durationMin: durMin,
        durationSec: edge.realSec,
        distanceKm: Math.max(0.1, Math.round((edge.walkMeters / 1000) * 10) / 10),
        color: '#183f32',
        coordinates: [
          [origin.lat, origin.lng],
          [st.lat, st.lng]
        ],
        label: `Walk to ${st.name}`,
        sublabel: `${Math.round(edge.walkMeters)} m walk`
      });
    } else if (edge.kind === 'transfer-walk') {
      const fromSt = stations[edge.fromStationId];
      const toSt = stations[edge.toStationId];
      const durMin = Math.max(2, Math.round(edge.realSec / 60));
      const sameHub = fromSt.name === toSt.name;
      const targetModeName = toSt.agency === 'cp' ? 'CP Rail' : 'Metro';
      legs.push({
        kind: 'transfer',
        fromStationId: fromSt.id,
        fromName: fromSt.name,
        toStationId: toSt.id,
        toName: toSt.name,
        durationMin: durMin,
        durationSec: edge.realSec,
        distanceKm: Math.max(0.1, Math.round((edge.walkMeters / 1000) * 10) / 10),
        color: '#183f32',
        coordinates: [
          [fromSt.lat, fromSt.lng],
          [toSt.lat, toSt.lng]
        ],
        label: sameHub
          ? `Transfer to ${targetModeName} at ${toSt.name}`
          : `Transfer walk to ${toSt.name}`,
        sublabel: sameHub
          ? edge.walkMeters < 80
            ? 'Station concourse'
            : `Station interchange (${Math.round(edge.walkMeters)} m)`
          : `From ${fromSt.name} (${Math.round(edge.walkMeters)} m)`
      });
    } else if (edge.kind === 'internal-transfer') {
      const st = stations[edge.stationId];
      const toLine = lines[edge.toLineId];
      const durMin = Math.max(2, Math.round(edge.transferSec / 60));
      legs.push({
        kind: 'transfer',
        fromStationId: st.id,
        fromName: st.name,
        toStationId: st.id,
        toName: st.name,
        durationMin: durMin,
        durationSec: edge.transferSec,
        distanceKm: 0.05,
        color: '#183f32',
        coordinates: [[st.lat, st.lng]],
        label: `Change at ${st.name} to ${toLine.name}`,
        sublabel: 'Station interchange'
      });
    } else if (edge.kind === 'egress-walk' && edge.realSec > 0) {
      const st = stations[edge.stationId];
      const durMin = Math.max(1, Math.round(edge.realSec / 60));
      legs.push({
        kind: 'walk',
        fromStationId: st.id,
        fromName: st.name,
        toName: destination.name,
        durationMin: durMin,
        durationSec: edge.realSec,
        distanceKm: Math.max(0.1, Math.round((edge.walkMeters / 1000) * 10) / 10),
        color: '#183f32',
        coordinates: [
          [st.lat, st.lng],
          [destination.lat, destination.lng]
        ],
        label: `Walk to ${destination.name}`,
        sublabel: `${Math.round(edge.walkMeters)} m walk`
      });
    }
  }
  flushActiveRide();

  const transitLegs = legs.filter((l) => l.kind === 'metro' || l.kind === 'rail');
  if (transitLegs.length === 0) {
    return null;
  }

  const totalRealSec = distReal.get('GOAL') || 600;
  const totalDurationMin = Math.max(5, Math.round(totalRealSec / 60));
  const totalDistanceKm = Math.max(
    0.5,
    Math.round(legs.reduce((sum, l) => sum + l.distanceKm, 0) * 10) / 10
  );
  const inVehicleKm = transitLegs.reduce((sum, l) => sum + l.distanceKm, 0);

  const hasMetro = transitLegs.some((l) => l.agency === 'metro');
  const hasCp = transitLegs.some((l) => l.agency === 'cp');
  const hasWalk = legs.some((l) => l.kind === 'walk');

  // Authentic Lisbon single-journey fare estimate
  let costEur = 1.85;
  let costCaption = 'Metro ticket';
  if (hasMetro && hasCp) {
    costEur = 3.7;
    costCaption = 'Metro + CP (or Navegante)';
  } else if (hasCp) {
    costEur = inVehicleKm <= 8 ? 1.45 : inVehicleKm <= 16 ? 1.9 : 2.4;
    costCaption = 'CP Urbanos ticket';
  }

  // Dynamic route summary title & kicker
  let modeSummary = 'Public transport';
  let kicker = 'PUBLIC TRANSPORT';
  if (hasMetro && hasCp) {
    modeSummary = 'Metro + CP Rail';
    kicker = 'METRO + CP RAIL';
  } else if (hasMetro) {
    modeSummary = hasWalk ? 'Metro + walk' : 'Metro';
    kicker = hasWalk ? 'METRO + WALK' : 'METRO DIRECT';
  } else if (hasCp) {
    modeSummary = hasWalk ? 'CP Rail + walk' : 'CP Rail';
    kicker = hasWalk ? 'CP RAIL + WALK' : 'CP RAIL DIRECT';
  }

  // Emissions based on real in-vehicle rail distance vs straight-road car baseline
  const roadBaselineKm = Math.max(
    0.5,
    Math.round((haversineMeters(origin.lat, origin.lng, destination.lat, destination.lng) * 1.26) / 100) / 10
  );
  const carBaselineCo2 = Math.round(roadBaselineKm * CAR_CO2_PER_KM * 100) / 100;
  const co2Kg = Math.round(inVehicleKm * RAIL_CO2_PER_KM * 100) / 100;
  const co2SavedKg = Math.max(0, Math.round((carBaselineCo2 - co2Kg) * 100) / 100);
  const points = Math.min(220, Math.round(25 + roadBaselineKm * 28));

  // Build steps for itinerary list (including colored line badge metadata!)
  const steps = legs.map((leg) => ({
    kind: leg.kind,
    label: leg.label,
    sublabel: leg.sublabel || '',
    duration: formatDur(leg.durationMin),
    highlighted: leg.kind === 'metro' || leg.kind === 'rail',
    badgeLabel: leg.shortName || null,
    badgeColor: leg.kind === 'metro' || leg.kind === 'rail' ? leg.color : null
  }));

  // Concatenate flattened polyline for compatibility with active-trip progress interpolation
  const polyline = [];
  for (const leg of legs) {
    for (const pt of leg.coordinates) {
      const prevPt = polyline[polyline.length - 1];
      if (!prevPt || prevPt[0] !== pt[0] || prevPt[1] !== pt[1]) {
        polyline.push(pt);
      }
    }
  }

  const lineBadges = transitLegs.map((leg) => ({
    label: leg.shortName,
    color: leg.color
  }));

  return {
    kicker,
    modeSummary,
    routeTitle: `${modeSummary} · ${formatDur(totalDurationMin)}`,
    distanceKm: totalDistanceKm,
    durationMin: totalDurationMin,
    durationLabel: formatDur(totalDurationMin),
    costEur,
    costSummary: `${formatEur(costEur)} · ${hasMetro && hasCp ? 'Metro + CP' : 'Ticket'}`,
    costCaption,
    co2Kg,
    co2SavedKg,
    points,
    legs,
    steps,
    lineBadges,
    polyline,
    transfersCount: Math.max(0, transitLegs.length - 1)
  };
}
