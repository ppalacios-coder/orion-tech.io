// One satellite picture of the site, cut and turned to its rectangle.
import { WORLD, toWorld } from './context.js';

const SERVICE = 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer';
const FINEST_PIXEL = 0.3; // meters, about the sharpest the imagery gets in Guatemala City
const MAX_PIXELS = 4096;
const TILE_SIZE = 256;
const MAX_ZOOM = 19;
export const CREDIT = 'Esri, Vantor, Earthstar Geographics, and the GIS User Community';

/** Returns { jpeg, columns, rows, pixel, capture }. The top edge is the site's far side, as drawn on the map. */
export async function loadSatellite(site) {
  const pixel = Math.max(FINEST_PIXEL, Math.max(site.width, site.depth) / MAX_PIXELS);
  const [columns, rows] = [site.width, site.depth].map((side) => Math.round(side / pixel));
  const [jpeg, capture] = await Promise.all([draw(site, columns, rows), describeCapture(site.center)]);
  return { jpeg, columns, rows, pixel, capture };
}

async function draw(site, columns, rows) {
  const corners = site.corners.map((corner) => toWorld(site.toLngLat(corner)));
  const [bottomLeft, , topRight, topLeft] = corners;
  const worldPerPixel = Math.hypot(topRight[0] - topLeft[0], topRight[1] - topLeft[1]) / columns;
  // The first zoom whose tiles are at least about as sharp as the picture.
  const zoom = Math.min(MAX_ZOOM, Math.ceil(Math.log2(WORLD / TILE_SIZE / worldPerPixel) - 0.2));
  const tile = WORLD / 2 ** zoom;

  const [xs, ys] = [0, 1].map((axis) => corners.map((corner) => corner[axis] / tile));
  const [left, top, right, bottom] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(Math.floor);
  const mosaic = new OffscreenCanvas((right - left + 1) * TILE_SIZE, (bottom - top + 1) * TILE_SIZE);
  const tiles = mosaic.getContext('2d');
  const jobs = [];
  for (let x = left; x <= right; x++) {
    for (let y = top; y <= bottom; y++) {
      jobs.push(loadTile(zoom, x, y).then((image) => tiles.drawImage(image, (x - left) * TILE_SIZE, (y - top) * TILE_SIZE)));
    }
  }
  await Promise.all(jobs);

  // Turn and cut the mosaic so that the site's corners land on the picture's corners.
  const onMosaic = ([x, y]) => [(x / tile - left) * TILE_SIZE, (y / tile - top) * TILE_SIZE];
  const [origin, across, down] = [topLeft, topRight, bottomLeft].map(onMosaic);
  const matrix = new DOMMatrix([
    (across[0] - origin[0]) / columns, (across[1] - origin[1]) / columns,
    (down[0] - origin[0]) / rows, (down[1] - origin[1]) / rows,
    origin[0], origin[1],
  ]).inverse();
  const picture = new OffscreenCanvas(columns, rows);
  const context = picture.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.setTransform(matrix);
  context.drawImage(mosaic, 0, 0);
  const blob = await picture.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  return new Uint8Array(await blob.arrayBuffer());
}

async function loadTile(zoom, x, y) {
  const response = await fetch(`${SERVICE}/tile/${zoom}/${y}/${x}`);
  if (!response.ok) throw new Error(`Satellite tile: HTTP ${response.status}`);
  return createImageBitmap(await response.blob());
}

/** Date, sharpness and position error of the picture at the site's center, when the service knows them. */
async function describeCapture([lng, lat]) {
  const query = new URLSearchParams({
    f: 'json', geometry: `${lng},${lat}`, geometryType: 'esriGeometryPoint', sr: 4326, tolerance: 1, returnGeometry: false,
    mapExtent: [lng - 0.005, lat - 0.005, lng + 0.005, lat + 0.005].join(), imageDisplay: '600,600,96',
  });
  try {
    const { results } = await (await fetch(`${SERVICE}/identify?${query}`)).json();
    const { 'DATE (YYYYMMDD)': date, 'RESOLUTION (M)': resolution, 'ACCURACY (M)': accuracy } = results[0].attributes;
    return { date: date.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3'), resolution, accuracy };
  } catch {
    return null;
  }
}

/** World file: places the picture in drawing coordinates, for programs that read it. */
export function worldFile(site, { columns, rows }) {
  const at = (column, row) => site.fromAxes([(column / columns - 0.5) * site.width, (0.5 - row / rows) * site.depth]);
  const [first, right, down] = [at(0.5, 0.5), at(1.5, 0.5), at(0.5, 1.5)];
  return [right[0] - first[0], right[1] - first[1], down[0] - first[0], down[1] - first[1], ...first].map((value) => value.toFixed(8)).join('\r\n');
}
