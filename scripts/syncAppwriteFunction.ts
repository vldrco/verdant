import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Copy the compiled Lisbon GTFS transit graph & router into functions/verdant-api/src/transit/
 * so the Appwrite Function folder is 100% self-contained during standalone deployment.
 */
const ROOT = join(import.meta.dir, '..');
const TARGET = join(ROOT, 'functions', 'verdant-api', 'src', 'transit');

mkdirSync(TARGET, { recursive: true });

const graphSrc = readFileSync(join(ROOT, 'src', 'data', 'lisbonTransitGraph.js'), 'utf-8');
writeFileSync(join(TARGET, 'lisbonTransitGraph.js'), graphSrc, 'utf-8');

const routerSrc = readFileSync(join(ROOT, 'src', 'services', 'transitRouter.js'), 'utf-8').replace(
  "from '../data/lisbonTransitGraph.js'",
  "from './lisbonTransitGraph.js'"
);
writeFileSync(join(TARGET, 'transitRouter.js'), routerSrc, 'utf-8');

const geoSrc = readFileSync(join(ROOT, 'src', 'services', 'geocoding.js'), 'utf-8');
writeFileSync(join(TARGET, 'geocoding.js'), geoSrc, 'utf-8');

console.log(`Synced self-contained transit & geocoding modules into ${TARGET}`);
