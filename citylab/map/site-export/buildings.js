// Chooses one set of buildings from the city's map (outlines and floors) and OpenStreetMap (some mapped heights).
import { ASSUMED_HEIGHT } from './context.js';
import { contains, overlaps, pointInside } from './shapes.js';

export const FLOOR_HEIGHT = 3; // meters
const TALL = 4; // floors from which the city's map gives a range instead of a count
const KIND = { counted: 'BUILDING-3D', mapped: 'BUILDING-3D', estimated: 'BUILDING-3D-HEIGHT-ESTIMATED', assumed: 'BUILDING-3D-HEIGHT-ASSUMED' };

/** All shapes in drawing meters. Returns [{ rings, height, base, kind, layer }]. */
export function chooseBuildings(osm, city) {
  const fromOsm = osm.map((building) => ({ ...building, kind: building.height === ASSUMED_HEIGHT ? 'assumed' : 'mapped' }));
  if (!city?.buildings.length) return fromOsm.map(withLayer);

  const parts = city.buildings.map((part) => ({ ...part, at: pointInside(part.rings) }));
  const measured = finder(fromOsm.filter(({ kind, base }) => kind === 'mapped' && base === 0));
  const older = finder(city.floors2021);

  // A tall mapped building over nothing but low parts is newer than the city's map.
  const covered = Map.groupBy(parts, ({ at }) => measured(at));
  const newer = new Set([...covered].filter(([building, below]) => building
    && building.height > (Math.max(...below.map(({ floors }) => floors[1])) + 2) * FLOOR_HEIGHT
    && below.every(({ floors }) => floors[1] < TALL)).map(([building]) => building));

  const chosen = parts.filter(({ at }) => !newer.has(measured(at))).map(({ rings, floors, at }) => {
    if (floors[0] === floors[1]) return { rings, base: 0, height: floors[0] * FLOOR_HEIGHT, kind: 'counted' };
    const building = measured(at);
    if (building?.height >= TALL * FLOOR_HEIGHT) return { rings, base: 0, height: building.height, kind: 'mapped' };
    const [low, high] = narrow(floors, older(at)?.floors);
    return { rings, base: 0, height: Math.round((low + high) / 2) * FLOOR_HEIGHT, kind: low === high ? 'counted' : 'estimated' };
  });
  const touching = finder(chosen, (one, other) => overlaps(one.rings, other.rings));
  return [...chosen, ...fromOsm.filter((building) => newer.has(building) || !touching(building))].map(withLayer);
}

const withLayer = (building) => ({ ...building, layer: KIND[building.kind] });

function narrow([low, high], other) {
  if (!other) return [low, high];
  const both = [Math.max(low, other[0]), Math.min(high, other[1])];
  if (both[0] <= both[1]) return both;
  return other[0] > high ? other : [low, high];
}

/** Finds the first shape that contains a point, or that `test` matches to another shape, using a grid of 50 m cells. */
function finder(shapes, test) {
  const cells = new Map();
  const cellsOf = (rings) => {
    const [xs, ys] = [0, 1].map((axis) => rings[0].map((point) => Math.floor(point[axis] / 50)));
    const keys = [];
    for (let x = Math.min(...xs); x <= Math.max(...xs); x++) for (let y = Math.min(...ys); y <= Math.max(...ys); y++) keys.push(`${x}/${y}`);
    return keys;
  };
  for (const shape of shapes) {
    for (const key of cellsOf(shape.rings)) {
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(shape);
    }
  }
  if (test) return (other) => cellsOf(other.rings).flatMap((key) => cells.get(key) ?? []).find((shape) => test(shape, other));
  return (point) => cells.get(point.map((value) => Math.floor(value / 50)).join('/'))
    ?.find(({ rings }) => contains(rings[0], point) && !rings.slice(1).some((hole) => contains(hole, point)));
}
