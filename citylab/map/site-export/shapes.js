// Small helpers for polygons: a list of rings, the outline first and then its holes.
import { ringArea } from './tiles.js';
import { earcut, polygonClipping } from './vendor/geo-tools.min.js';

export const middleOf = (ring) => [0, 1].map((axis) => ring.reduce((sum, point) => sum + point[axis], 0) / ring.length);

export function contains(ring, [x, y]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [ring[i], ring[j]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** True when two shapes share real ground, not only a wall. */
export function overlaps(one, other) {
  for (const axis of [0, 1]) {
    const [a, b] = [one, other].map(([ring]) => ring.map((point) => point[axis]));
    if (Math.max(...a) <= Math.min(...b) || Math.max(...b) <= Math.min(...a)) return false;
  }
  try {
    const shared = polygonClipping.intersection([one], [other]).reduce((sum, [ring]) => sum + ringArea(ring), 0);
    return shared > 0.1 * Math.min(ringArea(one[0]), ringArea(other[0]));
  } catch {
    return true;
  }
}

export function triangulate(rings) {
  const holes = rings.slice(1).map((_, i) => rings.slice(0, i + 1).flat().length);
  return earcut(rings.flat(2), holes);
}

/** A point that is inside the shape even when its middle is not: the center of its largest triangle. */
export function pointInside(rings) {
  const corners = rings.flat();
  const order = triangulate(rings);
  let [best, size] = [middleOf(rings[0]), 0];
  for (let i = 0; i < order.length; i += 3) {
    const triangle = [0, 1, 2].map((k) => corners[order[i + k]]);
    const area = ringArea(triangle);
    if (area > size) [best, size] = [middleOf(triangle), area];
  }
  return best;
}
