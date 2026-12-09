#!/usr/bin/env python3
"""
Compile an accurate, compact Lisbon Metro + CP Urbanos routing graph
from official Metropolitano de Lisboa and CP GTFS archives.
"""

import csv
import io
import json
import math
import statistics
import zipfile
from pathlib import Path

GTFS_DIR = Path('/home/ubuntu/.gemini/antigravity/brain/6c737784-5fdf-477c-938b-fae300a6c915/scratch/gtfs')
METRO_ZIP = GTFS_DIR / 'metro.zip'
CP_ZIP = GTFS_DIR / 'cp.zip'
OUT_FILE = Path('/home/ubuntu/Documents/ccu/src/data/lisbonTransitGraph.js')

PORTUGUESE_NAME_FIXES = {
    'Alcantara - Mar': 'Alcântara-Mar',
    'Alcantara - Terra': 'Alcântara-Terra',
    'Alges': 'Algés',
    'Agualva - Cacem': 'Agualva-Cacém',
    'Algueirao - Mem Martins': 'Algueirão-Mem Martins',
    'Belem': 'Belém',
    'Braco de Prata': 'Braço de Prata',
    'Cais do Sodre': 'Cais do Sodré',
    'Lisboa Oriente': 'Oriente',
    'Lisboa Rossio': 'Rossio (CP)',
    'Lisboa Santa Apolonia': 'Santa Apolónia (CP)',
    'Massama - Barcarena': 'Massamá-Barcarena',
    'Merces': 'Mercês',
    'Mira Sintra - Melecas': 'Mira Sintra-Meleças',
    'Monte Abraao': 'Monte Abraão',
    'Paco de Arcos': 'Paço de Arcos',
    'Povoa': 'Póvoa',
    'Queluz - Belas': 'Queluz-Belas',
    'Roma - Areeiro': 'Roma-Areeiro',
    'Sacavem': 'Sacavém',
    'Santa Cruz - Damaia': 'Santa Cruz-Damaia',
    'Sao Joao do Estoril': 'São João do Estoril',
    'Sao Pedro do Estoril': 'São Pedro do Estoril',
    'Baixa / Chiado': 'Baixa-Chiado',
}


def clean_name(name: str) -> str:
    raw = ' '.join((name or '').strip().split())
    return PORTUGUESE_NAME_FIXES.get(raw, raw)


def to_sec(t: str) -> int:
    h, m, s = map(int, t.strip().split(':'))
    return h * 3600 + m * 60 + s


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def build_metro_data():
    metro_lines_meta = {
        'A': ('metro-azul', 'Linha Azul', 'Azul', '#4e84c4', 6),
        'B': ('metro-amarela', 'Linha Amarela', 'Amarela', '#eab308', 6),
        'C': ('metro-verde', 'Linha Verde', 'Verde', '#00a98f', 6),
        'D': ('metro-vermelha', 'Linha Vermelha', 'Vermelha', '#e11d5a', 6),
    }

    stations = {}
    lines = {}
    same_station_transfer_sec = {}

    with zipfile.ZipFile(METRO_ZIP) as z:
        raw_stops = {}
        parent_of = {}
        for row in csv.DictReader(io.TextIOWrapper(z.open('stops.txt'), encoding='utf-8-sig')):
            sid = row['stop_id'].strip()
            parent = (row.get('parent_station') or '').strip()
            raw_stops[sid] = {
                'name': clean_name(row['stop_name']),
                'lat': round(float(row['stop_lat']), 6),
                'lng': round(float(row['stop_lon']), 6),
                'parent': parent,
            }
            parent_of[sid] = parent if parent else sid

        # Extract internal interchange transfer times
        transfer_samples = {}
        for row in csv.DictReader(io.TextIOWrapper(z.open('transfers.txt'), encoding='utf-8-sig')):
            p1 = parent_of.get(row['from_stop_id'].strip())
            p2 = parent_of.get(row['to_stop_id'].strip())
            sec = int(row.get('min_transfer_time') or 120)
            if p1 and p1 == p2 and sec >= 30:
                transfer_samples.setdefault(f'metro-{p1}', []).append(sec)
        for st_id, vals in transfer_samples.items():
            same_station_transfer_sec[st_id] = int(round(statistics.median(vals)))

        trips_by_route = {}
        for row in csv.DictReader(io.TextIOWrapper(z.open('trips.txt'), encoding='utf-8-sig')):
            rid = row['route_id'].strip()
            if rid in metro_lines_meta:
                trips_by_route.setdefault(rid, []).append(row['trip_id'].strip())

        stop_times = {}
        for row in csv.DictReader(io.TextIOWrapper(z.open('stop_times.txt'), encoding='utf-8-sig')):
            tid = row['trip_id'].strip()
            stop_times.setdefault(tid, []).append(
                (int(row['stop_sequence']), parent_of[row['stop_id'].strip()], to_sec(row['departure_time']))
            )

        for rid, (line_id, name, short_name, color, headway_min) in metro_lines_meta.items():
            tids = trips_by_route.get(rid, [])
            # Find the longest full-line sequence (direction 0)
            best_seq = []
            edge_durations = {}
            for tid in tids:
                seq = sorted(stop_times.get(tid, []))
                if not seq:
                    continue
                stop_ids = [s[1] for s in seq]
                if len(stop_ids) > len(best_seq):
                    best_seq = stop_ids
                for i in range(len(seq) - 1):
                    a, b = seq[i][1], seq[i + 1][1]
                    dt = seq[i + 1][2] - seq[i][2]
                    if 30 <= dt <= 600:
                        pair = tuple(sorted((a, b)))
                        edge_durations.setdefault(pair, []).append(dt)

            node_ids = []
            for parent_sid in best_seq:
                node_id = f'metro-{parent_sid}'
                node_ids.append(node_id)
                info = raw_stops[parent_sid]
                if node_id not in stations:
                    stations[node_id] = {
                        'id': node_id,
                        'name': info['name'],
                        'lat': info['lat'],
                        'lng': info['lng'],
                        'agency': 'metro',
                        'lines': [],
                    }
                if line_id not in stations[node_id]['lines']:
                    stations[node_id]['lines'].append(line_id)

            seg_sec = []
            for i in range(len(best_seq) - 1):
                pair = tuple(sorted((best_seq[i], best_seq[i + 1])))
                vals = edge_durations.get(pair, [105])
                seg_sec.append(int(round(statistics.median(vals))))

            lines[line_id] = {
                'id': line_id,
                'agency': 'metro',
                'name': name,
                'shortName': short_name,
                'color': color,
                'headwayMin': headway_min,
                'stops': node_ids,
                'segmentSec': seg_sec,
            }

    return stations, lines, same_station_transfer_sec


def build_cp_data():
    # Official CP Urbanos de Lisboa corridors
    cp_line_specs = [
        {
            'id': 'rail-sintra-oriente',
            'name': 'CP Linha de Sintra',
            'shortName': 'CP Sintra',
            'color': '#7c3aed',
            'headwayMin': 12,
            'route_ids': ['25-94_31039-94_61101', '25-94_61101-94_31039'],
            'start_stop': '94_31039',
            'end_stop': '94_61101',
        },
        {
            'id': 'rail-sintra-rossio',
            'name': 'CP Linha de Sintra',
            'shortName': 'CP Sintra',
            'color': '#7c3aed',
            'headwayMin': 12,
            'route_ids': ['25-94_59006-94_61101', '25-94_61101-94_59006'],
            'start_stop': '94_59006',
            'end_stop': '94_61101',
        },
        {
            'id': 'rail-sintra-melecas',
            'name': 'CP Linha de Sintra',
            'shortName': 'CP Sintra',
            'color': '#7c3aed',
            'headwayMin': 18,
            'route_ids': ['25-94_59006-94_62042', '25-94_62042-94_59006'],
            'start_stop': '94_59006',
            'end_stop': '94_62042',
        },
        {
            'id': 'rail-cascais',
            'name': 'CP Linha de Cascais',
            'shortName': 'CP Cascais',
            'color': '#0e7490',
            'headwayMin': 12,
            'route_ids': ['25-94_69005-94_69260', '25-94_69260-94_69005'],
            'start_stop': '94_69005',
            'end_stop': '94_69260',
        },
        {
            'id': 'rail-azambuja-alcantara',
            'name': 'CP Linha da Azambuja',
            'shortName': 'CP Azambuja',
            'color': '#c26a1b',
            'headwayMin': 15,
            'route_ids': ['25-94_67025-94_31310', '25-94_31310-94_67025'],
            'start_stop': '94_67025',
            'end_stop': '94_31310',
        },
        {
            'id': 'rail-azambuja-apolonia',
            'name': 'CP Linha da Azambuja',
            'shortName': 'CP Azambuja',
            'color': '#c26a1b',
            'headwayMin': 15,
            'route_ids': ['25-94_30007-94_33001', '25-94_33001-94_30007'],
            'start_stop': '94_30007',
            'end_stop': '94_33001',
        },
    ]

    stations = {}
    lines = {}

    with zipfile.ZipFile(CP_ZIP) as z:
        raw_stops = {}
        for row in csv.DictReader(io.TextIOWrapper(z.open('stops.txt'), encoding='utf-8-sig')):
            sid = row['stop_id'].strip()
            raw_stops[sid] = {
                'name': clean_name(row['stop_name']),
                'lat': round(float(row['stop_lat']), 6),
                'lng': round(float(row['stop_lon']), 6),
            }

        wanted_routes = set()
        for spec in cp_line_specs:
            wanted_routes.update(spec['route_ids'])

        trips_by_route = {}
        wanted_trips = set()
        for row in csv.DictReader(io.TextIOWrapper(z.open('trips.txt'), encoding='utf-8-sig')):
            rid = row['route_id'].strip()
            if rid in wanted_routes:
                tid = row['trip_id'].strip()
                trips_by_route.setdefault(rid, []).append(tid)
                wanted_trips.add(tid)

        stop_times = {}
        for row in csv.DictReader(io.TextIOWrapper(z.open('stop_times.txt'), encoding='utf-8-sig')):
            tid = row['trip_id'].strip()
            if tid in wanted_trips:
                stop_times.setdefault(tid, []).append(
                    (int(row['stop_sequence']), row['stop_id'].strip(), to_sec(row['departure_time']))
                )

        for spec in cp_line_specs:
            line_id = spec['id']
            tids = []
            for rid in spec['route_ids']:
                tids.extend(trips_by_route.get(rid, []))

            best_seq = []
            edge_durations = {}
            for tid in tids:
                seq = sorted(stop_times.get(tid, []))
                if not seq:
                    continue
                stop_ids = [s[1] for s in seq]
                # Keep full all-stop local service starting at start_stop -> end_stop
                if stop_ids[0] == spec['start_stop'] and stop_ids[-1] == spec['end_stop']:
                    if len(stop_ids) > len(best_seq):
                        best_seq = stop_ids
                for i in range(len(seq) - 1):
                    a, b = seq[i][1], seq[i + 1][1]
                    dt = seq[i + 1][2] - seq[i][2]
                    if 30 <= dt <= 1200:
                        pair = tuple(sorted((a, b)))
                        edge_durations.setdefault(pair, []).append(dt)

            if not best_seq:
                raise RuntimeError(f'No matching CP trip sequence found for {line_id}')

            node_ids = []
            for cp_sid in best_seq:
                node_id = f'cp-{cp_sid}'
                node_ids.append(node_id)
                info = raw_stops[cp_sid]
                if node_id not in stations:
                    stations[node_id] = {
                        'id': node_id,
                        'name': info['name'],
                        'lat': info['lat'],
                        'lng': info['lng'],
                        'agency': 'cp',
                        'lines': [],
                    }
                if line_id not in stations[node_id]['lines']:
                    stations[node_id]['lines'].append(line_id)

            seg_sec = []
            for i in range(len(best_seq) - 1):
                pair = tuple(sorted((best_seq[i], best_seq[i + 1])))
                vals = edge_durations.get(pair, [150])
                seg_sec.append(int(round(statistics.median(vals))))

            lines[line_id] = {
                'id': line_id,
                'agency': 'cp',
                'name': spec['name'],
                'shortName': spec['shortName'],
                'color': spec['color'],
                'headwayMin': spec['headwayMin'],
                'stops': node_ids,
                'segmentSec': seg_sec,
            }

    return stations, lines


def build_cross_agency_transfers(stations):
    # Verified physical Metro <-> CP interchanges across Greater Lisbon
    explicit_pairs = [
        ('metro-AE', 'cp-94_66035'),  # Areeiro (Verde) <-> Roma-Areeiro (CP Sintra/Azambuja)
        ('metro-RM', 'cp-94_66035'),  # Roma (Verde) <-> Roma-Areeiro (CP)
        ('metro-EC', 'cp-94_66050'),  # Entrecampos (Amarela) <-> Entrecampos (CP)
        ('metro-JZ', 'cp-94_66076'),  # Jardim Zoologico (Azul) <-> Sete Rios (CP)
        ('metro-RO', 'cp-94_59006'),  # Rossio (Verde) <-> Rossio (CP Sintra)
        ('metro-RE', 'cp-94_59006'),  # Restauradores (Azul) <-> Rossio (CP Sintra)
        ('metro-OR', 'cp-94_31039'),  # Oriente (Vermelha) <-> Oriente (CP)
        ('metro-CS', 'cp-94_69005'),  # Cais do Sodre (Verde) <-> Cais do Sodre (CP Cascais)
        ('metro-RB', 'cp-94_60095'),  # Reboleira (Azul) <-> Reboleira (CP Sintra)
        ('metro-SP', 'cp-94_30007'),  # Santa Apolonia (Azul) <-> Santa Apolonia (CP Azambuja)
        ('cp-94_69039', 'cp-94_67025'),  # Alcantara-Mar (Cascais) <-> Alcantara-Terra (Azambuja)
    ]

    transfers = []
    for a, b in explicit_pairs:
        if a not in stations or b not in stations:
            print(f'WARNING: missing transfer endpoint {a} or {b}')
            continue
        sa, sb = stations[a], stations[b]
        straight_m = haversine_m(sa['lat'], sa['lng'], sb['lat'], sb['lng'])
        walk_m = round(straight_m * 1.25)
        # Station exit + street/concourse walk at 1.2 m/s + entry barrier buffer
        walk_sec = max(120, int(round(walk_m / 1.2)) + 60)
        transfers.append({
            'from': a,
            'to': b,
            'walkMeters': walk_m,
            'walkSec': walk_sec,
        })
    return transfers


def main():
    metro_stations, metro_lines, same_station_transfers = build_metro_data()
    cp_stations, cp_lines = build_cp_data()

    all_stations = {**metro_stations, **cp_stations}
    all_lines = {**metro_lines, **cp_lines}
    transfers = build_cross_agency_transfers(all_stations)

    payload = {
        'stations': all_stations,
        'lines': all_lines,
        'transfers': transfers,
        'sameStationTransferSec': same_station_transfers,
    }

    js = (
        '/**\n'
        ' * Compiled Lisbon Metro & CP Urbanos transit routing graph.\n'
        ' * Generated directly from official Metropolitano de Lisboa & CP GTFS schedules.\n'
        ' */\n'
        f'export const LISBON_TRANSIT_GRAPH = {json.dumps(payload, ensure_ascii=False, separators=(",", ":"))};\n'
    )
    OUT_FILE.write_text(js, encoding='utf-8')

    print(f'Wrote {OUT_FILE} ({len(js):,} bytes)')
    print(f'Stations: {len(all_stations)} ({len(metro_stations)} Metro, {len(cp_stations)} CP)')
    print(f'Lines: {len(all_lines)} | Cross-agency transfers: {len(transfers)}')
    for lid, line in all_lines.items():
        total_min = round(sum(line['segmentSec']) / 60.0, 1)
        s0 = all_stations[line['stops'][0]]['name']
        s1 = all_stations[line['stops'][-1]]['name']
        print(f'  {lid}: {s0} <-> {s1} ({len(line["stops"])} stops, {total_min} min)')


if __name__ == '__main__':
    main()
