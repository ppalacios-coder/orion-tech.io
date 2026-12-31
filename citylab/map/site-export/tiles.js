// Reads vector map tiles and joins the shapes that a tile edge cuts in two.
// "World" units: web Mercator, 0 to WORLD from the west and from the north.
import { PbfReader, VectorTile, classifyRings, polygonClipping } from './vendor/geo-tools.min.js';

export const WORLD = 4096 * 2 ** 14; // one unit is about 0.58 m in Guatemala City

export function toWorld([lng, lat]) {
  return [((lng + 180) / 360) * WORLD, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * WORLD];
}

export function fromWorld([x, y]) {
  return [(x / WORLD) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) * 180) / Math.PI];
}

/** The usual web map grid: tile corners in world units. */
export const mercatorGrid = (zoom) => {
  const size = WORLD / 2 ** zoom;
  return {
    tileAt: (lngLat) => toWorld(lngLat).map((value) => Math.floor(value / size)),
    place: (column, row) => [column * size, row * size],
  };
};

/** Grid in plain degrees from [-180, 90], as used by some ArcGIS services. */
export const degreeGrid = (zoom) => {
  const size = 360 / 2 ** zoom;
  return {
    tileAt: ([lng, lat]) => [Math.floor((lng + 180) / size), Math.floor((90 - lat) / size)],
    place: (column, row) => toWorld([-180 + column * size, 90 - row * size]),
  };
};

/** Every tile over [west, south, east, north]; read(x, y) gives the bytes of one. Returns [{ box, features(layer, type) }]. */
export async function loadTiles([west, south, east, north], grid, read) {
  const [left, top] = grid.tileAt([west, north]);
  const [right, bottom] = grid.tileAt([east, south]);
  const jobs = [];
  for (let x = left; x <= right; x++) for (let y = top; y <= bottom; y++) jobs.push(loadTile(grid, read, x, y));
  return Promise.all(jobs);
}

/** A tile from a web address, or nothing where the server has none. */
export async function fetchTile(url) {
  const response = await fetch(url);
  if (response.status === 404 || response.status === 204) return null;
  if (!response.ok) throw new Error(`Map tile: HTTP ${response.status}`);
  return response.arrayBuffer();
}

async function loadTile(grid, read, column, row) {
  const data = await read(column, row);
  const { layers } = data ? new VectorTile(new PbfReader(new Uint8Array(data))) : { layers: {} };
  const box = [...grid.place(column, row), ...grid.place(column + 1, row + 1)];
  return {
    box,
    /** type 2: lines, type 3: polygons (each geometry is one polygon: outline, then holes). */
    * features(name, type) {
      const layer = layers[name];
      for (let i = 0; i < (layer?.length ?? 0); i++) {
        const feature = layer.feature(i);
        if (feature.type !== type) continue;
        const { extent } = layer;
        const place = (line) => line.map(({ x, y }) => grid.place(column + x / extent, row + y / extent));
        const geometry = feature.loadGeometry();
        yield {
          properties: feature.properties,
          geometries: type === 2 ? geometry.map(place) : classifyRings(geometry).map((rings) => rings.map(place)),
        };
      }
    },
  };
}

// ---------- Joining tiles ----------

/** The part of a polygon inside its own tile, with the stretches where the tile edge cuts it. */
export function cutToTile(rings, box) {
  const [left, top, right, bottom] = box;
  if (rings[0].every(([x, y]) => x > left && x < right && y > top && y < bottom)) return [{ rings, cuts: [] }];
  let parts;
  try {
    parts = polygonClipping.intersection([rings], [[[left, top], [right, top], [right, bottom], [left, bottom]]]);
  } catch {
    return []; // a broken outline in the source
  }
  return parts.map((part) => ({
    rings: part,
    cuts: part.flatMap((ring) => ring.slice(1).flatMap((to, i) => [0, 1].flatMap((axis) => {
      const from = ring[i];
      const edge = [box[axis], box[axis + 2]].find((value) => from[axis] === value && to[axis] === value);
      return edge === undefined ? [] : [{ line: `${axis}/${edge}`, from: Math.min(from[1 - axis], to[1 - axis]), to: Math.max(from[1 - axis], to[1 - axis]) }];
    }))),
  }));
}

/**
 * Joins the parts of a shape that several tiles share. Parts belong together when they have the same key
 * and the tile edge cuts them along the same stretch, to within `tolerance` world units.
 */
export function joinParts(shapes, tolerance) {
  const parent = shapes.map((_, i) => i);
  const root = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const edges = Map.groupBy(
    shapes.flatMap(({ key, cuts }, shape) => cuts.map((cut) => ({ ...cut, shape, line: `${key}/${cut.line}` }))),
    ({ line }) => line,
  );
  for (const cuts of edges.values()) {
    cuts.sort((a, b) => a.from - b.from);
    cuts.forEach((cut, i) => {
      for (let j = i + 1; j < cuts.length && cuts[j].from - cut.from <= tolerance; j++) {
        if (Math.abs(cuts[j].to - cut.to) <= tolerance) parent[root(cuts[j].shape)] = root(cut.shape);
      }
    });
  }
  return [...Map.groupBy(shapes, (_, i) => root(i)).values()].flatMap((group) => {
    const { cuts, ...shape } = group[0];
    let polygons = group.map(({ rings }) => rings);
    if (group.length > 1) {
      try {
        polygons = polygonClipping.union(...polygons.map((rings) => [rings]));
      } catch {
        // keep the parts as they are
      }
    }
    return polygons.map((rings) => ({ ...shape, rings: rings.map(openRing).map(withoutStraightPoints).filter((ring) => ring.length > 2) }))
      .filter(({ rings }) => rings.length);
  });
}

// ---------- Plane geometry ----------

function openRing(ring) {
  const last = ring.at(-1);
  return ring[0][0] === last[0] && ring[0][1] === last[1] ? ring.slice(0, -1) : ring;
}

/** Drops points that a tile edge or the source left in the middle of a straight side (within 1 cm). */
function withoutStraightPoints(ring) {
  return ring.filter(([x, y], i) => {
    const [ax, ay] = ring.at(i - 1);
    const [bx, by] = ring[(i + 1) % ring.length];
    const side = Math.hypot(bx - ax, by - ay);
    const ahead = (x - ax) * (bx - ax) + (y - ay) * (by - ay);
    return side === 0 || ahead < 0 || ahead > side ** 2 || Math.abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / side > 0.017;
  });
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
