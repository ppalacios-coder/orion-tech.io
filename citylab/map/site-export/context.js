// Streets, buildings, water and green areas from the map's own OpenStreetMap vector tiles.
import { PbfReader, VectorTile, classifyRings, polygonClipping } from './vendor/geo-tools.min.js';

const SOURCE = 'https://tiles.openfreemap.org/planet';
const ZOOM = 14;
const EXTENT = 4096;
export const WORLD = EXTENT * 2 ** ZOOM;

const ROAD_LAYERS = {
  motorway: 'ROAD-PRIMARY', trunk: 'ROAD-PRIMARY', primary: 'ROAD-PRIMARY',
  secondary: 'ROAD-SECONDARY', tertiary: 'ROAD-SECONDARY',
  minor: 'ROAD-LOCAL', busway: 'ROAD-LOCAL',
  service: 'ROAD-SERVICE', track: 'ROAD-SERVICE', raceway: 'ROAD-SERVICE',
  path: 'ROAD-PATH', rail: 'RAIL', transit: 'RAIL',
};
const LINE_LAYERS = {
  transportation: ({ class: kind = '' }) => ROAD_LAYERS[kind.replace('_construction', '')],
  waterway: () => 'WATER',
  aeroway: () => 'LANDUSE',
};
const AREA_LAYERS = {
  water: () => 'WATER',
  park: () => 'GREEN',
  landcover: ({ class: kind }) => (['grass', 'wood'].includes(kind) ? 'GREEN' : null),
  landuse: ({ class: kind }) => (kind === 'residential' ? null : 'LANDUSE'),
  aeroway: () => 'LANDUSE',
};
// The tiles give this height to every building with no mapped height or floor count.
export const ASSUMED_HEIGHT = 5;

/**
 * Everything inside [west, south, east, north], in tile units on the whole world.
 * lines: [{ layer, points }], areas: [{ layer, rings }], buildings: [{ height, base, rings }], names: [{ name, points }]
 */
export async function loadContext([west, south, east, north]) {
  const response = await fetch(SOURCE);
  if (!response.ok) throw new Error(`Map data: HTTP ${response.status}`);
  const { tiles: [template] } = await response.json();
  const [left, top] = toWorld([west, north]).map((value) => Math.floor(value / EXTENT));
  const [right, bottom] = toWorld([east, south]).map((value) => Math.floor(value / EXTENT));
  const jobs = [];
  for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) jobs.push(loadTile(template, x, y));

  const context = { lines: [], names: [] };
  const areas = [];
  const buildings = [];
  for (const { x, y, layers } of await Promise.all(jobs)) {
    const [ox, oy] = [x * EXTENT, y * EXTENT];
    const place = (ring) => ring.map((point) => [point.x + ox, point.y + oy]);
    const tileBox = [ox, oy, ox + EXTENT, oy + EXTENT];

    for (const [source, layerOf] of Object.entries(LINE_LAYERS)) {
      for (const { feature, geometry } of features(layers[source], 2)) {
        const layer = layerOf(feature.properties);
        if (layer) for (const line of geometry) for (const points of clipLine(place(line), tileBox)) context.lines.push({ layer, points });
      }
    }
    for (const { feature, geometry } of features(layers.transportation_name, 2)) {
      const { name } = feature.properties;
      if (name) for (const line of geometry) for (const points of clipLine(place(line), tileBox)) context.names.push({ name, points });
    }
    for (const [source, layerOf] of Object.entries(AREA_LAYERS)) {
      for (const { feature, geometry } of features(layers[source], 3)) {
        const layer = layerOf(feature.properties);
        if (layer) for (const rings of classifyRings(geometry)) areas.push({ key: `${source}/${feature.properties.class}`, layer, ...cut(rings, place, tileBox) });
      }
    }
    for (const { feature, geometry } of features(layers.building, 3)) {
      const { render_height: height = ASSUMED_HEIGHT, render_min_height: base = 0, hide_3d: hidden } = feature.properties;
      if (hidden) continue; // an outline whose parts are mapped separately
      for (const rings of classifyRings(geometry)) buildings.push({ key: `${height}/${base}`, height, base, ...cut(rings, place, tileBox) });
    }
  }
  return { ...context, areas: joinTiles(areas), buildings: joinTiles(buildings) };
}

async function loadTile(template, x, y) {
  const response = await fetch(template.replace('{z}', ZOOM).replace('{x}', x).replace('{y}', y));
  if (response.status === 404 || response.status === 204) return { x, y, layers: {} };
  if (!response.ok) throw new Error(`Map tile: HTTP ${response.status}`);
  return { x, y, layers: new VectorTile(new PbfReader(new Uint8Array(await response.arrayBuffer()))).layers };
}

function* features(layer, type) {
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const feature = layer.feature(i);
    if (feature.type === type) yield { feature, geometry: feature.loadGeometry() };
  }
}

export function toWorld([lng, lat]) {
  return [((lng + 180) / 360) * WORLD, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * WORLD];
}

export function fromWorld([x, y]) {
  return [(x / WORLD) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) * 180) / Math.PI];
}

// ---------- Joining tiles ----------
// A tile repeats what lies just past its edge, and cuts large shapes a little further out.

function cut(rings, place, [left, top, right, bottom]) {
  const placed = rings.map(place);
  const [xs, ys] = [0, 1].map((axis) => placed[0].map((point) => point[axis]));
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  return { rings: placed, box, overlaps: box[0] < left || box[1] < top || box[2] > right || box[3] > bottom };
}

function joinTiles(shapes) {
  const result = shapes.filter(({ overlaps }) => !overlaps);
  const groups = Map.groupBy(shapes.filter(({ overlaps }) => overlaps), ({ key }) => key);
  for (const group of groups.values()) {
    // Only shapes that share real area are the same object; neighbors that touch stay apart.
    const clusters = [];
    for (const shape of group) {
      const same = clusters.filter((cluster) => cluster.some((other) => isSame(shape, other)));
      for (const cluster of same) clusters.splice(clusters.indexOf(cluster), 1);
      clusters.push([shape, ...same.flat()]);
    }
    for (const cluster of clusters) {
      const [first] = cluster;
      if (cluster.length === 1) result.push(first);
      else for (const rings of polygonClipping.union(...cluster.map(({ rings: polygon }) => [polygon]))) result.push({ ...first, rings });
    }
  }
  return result.map(({ rings, ...shape }) => ({ ...shape, rings: rings.map(openRing) }));
}

function isSame(a, b) {
  if (a.box[0] >= b.box[2] || b.box[0] >= a.box[2] || a.box[1] >= b.box[3] || b.box[1] >= a.box[3]) return false;
  const shared = polygonClipping.intersection([a.rings], [b.rings]).reduce((sum, [ring]) => sum + ringArea(ring), 0);
  return shared > 0.3 * Math.min(ringArea(a.rings[0]), ringArea(b.rings[0]));
}

// ---------- Plane geometry ----------

export function openRing(ring) {
  const last = ring.at(-1);
  return ring[0][0] === last[0] && ring[0][1] === last[1] ? ring.slice(0, -1) : ring;
}

export function ringArea(ring) {
  return Math.abs(ring.reduce((sum, [x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length];
    return sum + (x - ring[0][0]) * (ny - ring[0][1]) - (nx - ring[0][0]) * (y - ring[0][1]);
  }, 0)) / 2;
}

/** The parts of a line inside [minX, minY, maxX, maxY]. */
export function clipLine(points, [minX, minY, maxX, maxY]) {
  const parts = [];
  let part = null;
  for (let i = 1; i < points.length; i++) {
    const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
    const [dx, dy] = [x1 - x0, y1 - y0];
    let [t0, t1] = [0, 1];
    for (const [p, q] of [[-dx, x0 - minX], [dx, maxX - x0], [-dy, y0 - minY], [dy, maxY - y0]]) {
      if (p === 0) { if (q < 0) t1 = -1; } else if (p < 0) t0 = Math.max(t0, q / p); else t1 = Math.min(t1, q / p);
    }
    if (t0 >= t1) { part = null; continue; }
    if (!part || t0 > 0) parts.push(part = [[x0 + dx * t0, y0 + dy * t0]]);
    part.push([x0 + dx * t1, y0 + dy * t1]);
    if (t1 < 1) part = null;
  }
  return parts;
}
