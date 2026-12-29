// Ground heights from the map's own elevation tiles, plus the terrain grid and its contours.
const TILES = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium';
const ZOOM = 14;
const TILE_SIZE = 256;
const MIN_SPACING = 10; // the source is about 30 m, so a finer grid adds no detail
const MAX_CELLS = 126; // keeps the terrain in one polyface mesh (at most 32 000 triangles)

export function worldPixel([lng, lat]) {
  const size = TILE_SIZE * 2 ** ZOOM;
  return [((lng + 180) / 360) * size, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * size];
}

/** Returns height(lngLat) in meters above sea level, valid inside the given [west, south, east, north]. */
export async function loadElevation([west, south, east, north]) {
  const [left, top] = worldPixel([west, north]).map((value) => Math.floor((value - 1) / TILE_SIZE));
  const [right, bottom] = worldPixel([east, south]).map((value) => Math.floor((value + 1) / TILE_SIZE));
  const tiles = new Map();
  const jobs = [];
  for (let x = left; x <= right; x++) {
    for (let y = top; y <= bottom; y++) jobs.push(loadTile(x, y).then((data) => tiles.set(`${x}/${y}`, data)));
  }
  await Promise.all(jobs);

  const pixel = (x, y) => {
    const data = tiles.get(`${Math.floor(x / TILE_SIZE)}/${Math.floor(y / TILE_SIZE)}`);
    if (!data) throw new Error('Point outside the loaded elevation tiles');
    const i = ((y % TILE_SIZE) * TILE_SIZE + (x % TILE_SIZE)) * 4;
    return data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768;
  };
  return (lngLat) => {
    const [px, py] = worldPixel(lngLat).map((value) => value - 0.5);
    const [x, y] = [Math.floor(px), Math.floor(py)];
    const [fx, fy] = [px - x, py - y];
    return (pixel(x, y) * (1 - fx) + pixel(x + 1, y) * fx) * (1 - fy)
      + (pixel(x, y + 1) * (1 - fx) + pixel(x + 1, y + 1) * fx) * fy;
  };
}

async function loadTile(x, y) {
  const response = await fetch(`${TILES}/${ZOOM}/${x}/${y}.png`);
  if (!response.ok) throw new Error(`Elevation tile: HTTP ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const context = new OffscreenCanvas(TILE_SIZE, TILE_SIZE).getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  return context.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
}

/** Regular grid over the site: vertices, triangles, and the height of that same surface at any point. */
export function buildGrid(site, heightAt) {
  const columns = Math.min(MAX_CELLS, Math.ceil(site.width / MIN_SPACING));
  const rows = Math.min(MAX_CELLS, Math.ceil(site.depth / MIN_SPACING));
  const [du, dv] = [site.width / columns, site.depth / rows];
  const vertices = [];
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= columns; i++) {
      const point = site.fromAxes([i * du - site.width / 2, j * dv - site.depth / 2]);
      vertices.push([...point, heightAt(point)]);
    }
  }
  const index = (i, j) => j * (columns + 1) + i;
  const faces = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      const [a, b, c, d] = [index(i, j), index(i + 1, j), index(i + 1, j + 1), index(i, j + 1)];
      faces.push([a, b, c], [a, c, d]);
    }
  }
  const surface = (point) => {
    const [u, v] = site.toAxes(point);
    const [gu, gv] = [(u + site.width / 2) / du, (v + site.depth / 2) / dv];
    if (gu < 0 || gv < 0 || gu > columns || gv > rows) return heightAt(point);
    const [i, j] = [Math.min(columns - 1, Math.floor(gu)), Math.min(rows - 1, Math.floor(gv))];
    const [fu, fv] = [gu - i, gv - j];
    const [a, b, c, d] = [index(i, j), index(i + 1, j), index(i + 1, j + 1), index(i, j + 1)].map((k) => vertices[k][2]);
    return fu >= fv ? a + (b - a) * fu + (c - b) * fv : a + (c - d) * fu + (d - a) * fv;
  };
  return { vertices, faces, surface, spacing: Math.max(du, dv) };
}

/** Contour lines of the grid's triangles: [{ level, points, closed }]. */
export function contours({ vertices, faces }, interval) {
  const heights = vertices.map((vertex) => vertex[2]);
  const low = heights.reduce((a, b) => Math.min(a, b));
  const high = heights.reduce((a, b) => Math.max(a, b));
  const lines = [];
  for (let level = Math.ceil(low / interval) * interval; level <= high; level += interval) {
    const links = new Map(); // crossed edge -> its point and the crossed edges next to it
    const above = (i) => heights[i] >= level;
    const cross = (i, j) => {
      const [a, b] = i < j ? [i, j] : [j, i];
      const key = a * vertices.length + b;
      if (!links.has(key)) {
        const f = (level - heights[a]) / (heights[b] - heights[a]);
        links.set(key, { point: [0, 1].map((axis) => vertices[a][axis] + (vertices[b][axis] - vertices[a][axis]) * f), next: [] });
      }
      return key;
    };
    for (const [a, b, c] of faces) {
      const crossed = [[a, b], [b, c], [c, a]].filter(([i, j]) => above(i) !== above(j));
      if (crossed.length !== 2) continue;
      const [from, to] = crossed.map(([i, j]) => cross(i, j));
      links.get(from).next.push(to);
      links.get(to).next.push(from);
    }
    const walk = (start) => {
      const points = [];
      let key = start;
      while (key !== undefined) {
        const link = links.get(key);
        points.push(link.point);
        links.delete(key);
        key = link.next.find((candidate) => links.has(candidate));
      }
      return points;
    };
    for (const [key, { next }] of [...links]) if (next.length === 1 && links.has(key)) lines.push({ level, points: walk(key), closed: false });
    for (const key of [...links.keys()]) if (links.has(key)) lines.push({ level, points: walk(key), closed: true });
  }
  return lines.map((line) => ({ ...line, points: withoutRepeats(line.points) })).filter(({ points }) => points.length > 1);
}

const withoutRepeats = (points) => points.filter((point, i) => i === 0 || Math.hypot(point[0] - points[i - 1][0], point[1] - points[i - 1][1]) > 0.001);
