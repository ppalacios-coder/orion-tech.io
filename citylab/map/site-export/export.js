// Builds the site package: 3D and 2D drawings, terrain points and a description, in one ZIP file.
import { FLOOR_HEIGHT, chooseBuildings } from './buildings.js';
import { CITY_CREDIT, loadCity } from './city.js';
import { ASSUMED_HEIGHT, loadContext } from './context.js';
import { Dxf } from './dxf.js';
import { convexHull, toMesh } from './models.js';
import { fromGtm, toGtm, toUtm } from './projection.js';
import { texturedMesh } from './glb.js';
import { CREDIT, loadSatellite, worldFile } from './satellite.js';
import { middleOf, overlaps, triangulate } from './shapes.js';
import { buildGrid, contours, loadElevation } from './terrain.js';
import { clipLine, fromWorld, ringArea } from './tiles.js';
import { strToU8, zipSync } from './vendor/geo-tools.min.js';

const MARGIN = 250; // meters loaded around the site, for buildings that reach past its edge
const DRAPE_STEP = 5;
const SMALLEST_BUILDING = 4; // square meters

/** A rectangle on the ground. Its own axes are u (right) and v (up) for a map turned by `bearing`. */
export function createSite({ center, width, depth, bearing }) {
  const gtm = toGtm(center);
  const origin = gtm.map(Math.round); // drawings are placed around this point
  const [cos, sin] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
  const middle = gtm.map((value, axis) => value - origin[axis]);
  const site = {
    center, width, depth, bearing, origin,
    fromAxes: ([u, v]) => [middle[0] + u * cos + v * sin, middle[1] - u * sin + v * cos],
    toAxes: ([x, y]) => {
      const [dx, dy] = [x - middle[0], y - middle[1]];
      return [dx * cos - dy * sin, dx * sin + dy * cos];
    },
    toLngLat: ([x, y]) => fromGtm([x + origin[0], y + origin[1]]),
    fromLngLat: (lngLat) => toGtm(lngLat).map((value, axis) => value - origin[axis]),
  };
  site.box = [-width / 2, -depth / 2, width / 2, depth / 2];
  site.corners = [[0, 1], [2, 1], [2, 3], [0, 3]].map(([u, v]) => site.fromAxes([site.box[u], site.box[v]]));
  site.includes = (point) => {
    const [u, v] = site.toAxes(point);
    return Math.abs(u) <= width / 2 && Math.abs(v) <= depth / 2;
  };
  return site;
}

function bounds(site, lot) {
  const points = [...site.corners, ...(lot?.rings[0] ?? []).map(site.fromLngLat)];
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [left, right] = [Math.min(...xs) - MARGIN, Math.max(...xs) + MARGIN];
  const [low, high] = [Math.min(...ys) - MARGIN, Math.max(...ys) + MARGIN];
  const corners = [[left, low], [right, low], [right, high], [left, high]].map(site.toLngLat);
  const [lngs, lats] = [0, 1].map((axis) => corners.map((point) => point[axis]));
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
}

/**
 * options: { terrain, linework, objects, satellite, interval, fromZero, lot }
 * lot: { rings: [[lng, lat]], zone, source, byHand, note } marked on the map, or null; models: loadedBuildings() from the map.
 */
export async function exportSite(site, options, models = []) {
  const area = bounds(site, options.lot);
  const needsContext = options.linework || options.objects;
  const [heightAt, context, city, picture] = await Promise.all([
    options.terrain ? loadElevation(area) : null,
    needsContext ? loadContext(area) : null,
    // OpenStreetMap alone still makes a useful export when the city's maps do not answer.
    needsContext ? loadCity(area).catch((error) => { console.error('CityLab: the city maps are not available', error); }) : null,
    options.satellite ? loadSatellite(site) : null,
  ]);

  const [flat, solid] = [new Dxf(), new Dxf()];
  const files = {};
  const facts = { counts: {}, cityFailed: needsContext && !city, cityEmpty: city && !city.outlines.length && !city.buildings.length };
  const count = (name, amount = 1) => { facts.counts[name] = (facts.counts[name] ?? 0) + amount; };

  // Terrain. Without it, everything sits on a flat plane at 0.
  let ground = () => 0;
  let surface = { vertices: site.corners.map((corner) => [...corner, 0]), faces: [[0, 1, 2], [0, 2, 3]] };
  if (options.terrain) {
    const real = buildGrid(site, (point) => heightAt(site.toLngLat(point)));
    const heights = real.vertices.map((vertex) => vertex[2]);
    facts.low = heights.reduce((a, b) => Math.min(a, b));
    facts.high = heights.reduce((a, b) => Math.max(a, b));
    facts.spacing = real.spacing;
    facts.datum = options.fromZero ? Math.floor(facts.low) : 0;
    const vertices = real.vertices.map(([x, y, z]) => [x, y, z - facts.datum]);
    ground = (point) => real.surface(point) - facts.datum;
    surface = { vertices, faces: real.faces };
    solid.mesh('TERRAIN-MESH', vertices, real.faces);
    files['terrain_points.csv'] = vertices.map((vertex) => vertex.map((value) => value.toFixed(3)).join()).join('\r\n');
    for (const { level, points, closed } of contours(real, options.interval)) {
      const major = Math.round(level / options.interval) % 5 === 0;
      const layer = major ? 'CONTOUR-MAJOR' : 'CONTOUR-MINOR';
      flat.polyline2d(layer, points, closed);
      solid.polyline3d(layer, points.map((point) => [...point, level - facts.datum]), closed);
      if (major) label(flat, layer, points, String(level), 2, 40);
      count('contour lines');
    }
  }

  if (picture) {
    facts.picture = picture;
    files['satellite.jpg'] = picture.jpeg;
    files['satellite.jgw'] = worldFile(site, picture);
    const onImage = (point) => {
      const [u, v] = site.toAxes(point);
      return [u / site.width + 0.5, 0.5 - v / site.depth];
    };
    files['terrain_satellite.glb'] = texturedMesh({ ...surface, uvs: surface.vertices.map(onImage), jpeg: picture.jpeg });
  }

  const drape = (points) => densify(points).map((point) => [...point, ground(point)]);
  const draw = (layer, points, closed = false) => {
    flat.polyline2d(layer, points, closed);
    if (layer === 'BUILDING-FOOTPRINT' && options.objects) return; // the 3D building already shows it
    const draped = drape(closed ? [...points, points[0]] : points);
    solid.polyline3d(layer, closed ? draped.slice(0, -1) : draped, closed);
  };
  draw('SITE-BOUNDARY', site.corners, true);

  const place = (points) => points.map((point) => site.fromLngLat(fromWorld(point)));
  const placeAll = (shapes = []) => shapes.map((shape) => ({ ...shape, rings: shape.rings.map(place) }));
  const insideSite = (points) => clipLine(points.map(site.toAxes), site.box).map((part) => part.map(site.fromAxes));
  // Closed when the whole outline is on the site, and cut at the site boundary otherwise.
  const drawOutline = (layer, ring) => {
    if (ring.every(site.includes)) return draw(layer, ring, true);
    for (const part of insideSite([...ring, ring[0]])) draw(layer, part);
  };

  const shown = options.objects ? models.map((model) => placeModel(model, site, ground)).filter(({ at }) => site.includes(at)) : [];
  const onSite = placeAll(context?.buildings).filter(({ rings }) => site.includes(middleOf(rings[0])));
  const cityOnSite = city && {
    buildings: placeAll(city.buildings).filter(({ rings }) => site.includes(middleOf(rings[0]))),
    floors2021: placeAll(city.floors2021),
  };
  const buildings = chooseBuildings(onSite, cityOnSite)
    .filter(({ rings }) => ringArea(rings[0]) > SMALLEST_BUILDING)
    .filter(({ rings }) => !shown.some(({ hull }) => overlaps([hull], rings)));

  if (options.lot) {
    // Whole, even where it leaves the site, so that its area can be measured. It is also on LOT, like any other.
    const rings = options.lot.rings.map((ring) => ring.map(site.fromLngLat));
    for (const ring of rings) draw('LOT-SELECTED', ring, true);
    facts.lot = {
      area: lotArea(rings),
      center: middleOf(rings[0]),
      inside: rings[0].every(site.includes),
    };
  }

  if (options.linework) {
    for (const { layer, points } of context.lines) {
      for (const part of insideSite(place(points))) {
        draw(layer, part);
        count(layer === 'RAIL' || layer === 'WATER' || layer === 'LANDUSE' ? 'other lines' : 'street and path lines');
      }
    }
    for (const { layer, rings } of placeAll(context.areas)) {
      for (const ring of rings) drawOutline(layer, ring);
      if (rings[0].some(site.includes)) count('water, green and land use areas');
    }
    for (const { layer, rings } of placeAll(city?.outlines)) {
      for (const ring of rings) drawOutline(layer, ring);
      if (rings[0].some(site.includes)) count({ LOT: 'lots', BLOCK: 'blocks', CURB: 'curb outlines', MEDIAN: 'medians' }[layer]);
    }
    for (const { rings } of buildings) for (const ring of rings) draw('BUILDING-FOOTPRINT', ring, true);
    count('building footprints', buildings.length);
    const longest = new Map();
    for (const { name, points } of context.names) {
      for (const part of insideSite(place(points))) if (length(part) > length(longest.get(name) ?? [])) longest.set(name, part);
    }
    for (const [name, points] of longest) label(flat, 'ROAD-NAMES', points, name, 3, 15);
    count('street names', longest.size);
  }

  if (options.objects) {
    for (const building of buildings) {
      const { vertices, faces } = extrude(building, ground);
      solid.mesh(building.layer, vertices, faces);
      count({
        counted: '3D buildings with a floor count', mapped: '3D buildings with a mapped height',
        estimated: '3D buildings with a height estimated from a range of floors', assumed: '3D buildings with an assumed height',
      }[building.kind]);
    }
    for (const { collection, vertices, faces } of shown) {
      solid.mesh(collection === 'pxp' ? 'MODEL-PXP' : 'MODEL-UFM', vertices, faces);
      count(`${collection.toUpperCase()} models`);
    }
  }

  if (options.terrain || needsContext || options.lot) files['site_3d.dxf'] = solid.toString();
  if (options.linework || options.terrain || options.lot) files['site_2d.dxf'] = flat.toString();
  files['README.txt'] = describe(site, options, facts, Object.keys(files));
  const largest = Math.max(...Object.values(files).map(({ length: size }) => size));
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([name, content]) => [name, typeof content === 'string' ? strToU8(content) : content])));
  return { blob: new Blob([zip], { type: 'application/zip' }), name: fileName(site), counts: facts.counts, cityFailed: facts.cityFailed, cityEmpty: facts.cityEmpty, largest };
}

/** Outline minus holes. */
export const lotArea = (rings) => rings.reduce((sum, ring, i) => sum + (i ? -1 : 1) * ringArea(ring), 0);

const distance = ([ax, ay], [bx, by]) => Math.hypot(bx - ax, by - ay);
const length = (points) => points.reduce((sum, point, i) => (i ? sum + distance(points[i - 1], point) : 0), 0);

function densify(points) {
  return points.flatMap((point, i) => {
    if (!i) return [point];
    const from = points[i - 1];
    const steps = Math.max(1, Math.ceil(distance(from, point) / DRAPE_STEP));
    return Array.from({ length: steps }, (_, k) => [0, 1].map((axis) => from[axis] + ((point[axis] - from[axis]) * (k + 1)) / steps));
  });
}

/** Text along the middle segment of a line, always readable from below. */
function label(dxf, layer, points, value, height, shortest) {
  if (length(points) < shortest) return;
  const i = Math.max(1, Math.floor(points.length / 2));
  const [[ax, ay], [bx, by]] = [points[i - 1], points[i]];
  let degrees = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
  if (degrees > 90) degrees -= 180;
  if (degrees <= -90) degrees += 180;
  dxf.text(layer, [(ax + bx) / 2, (ay + by) / 2], height, value, degrees);
}

/** Closed volume. The roof is `height` above the average ground, and the walls go down to the lowest ground. */
function extrude({ rings, height, base }, ground) {
  const outline = rings[0].map(ground);
  const average = outline.reduce((sum, value) => sum + value, 0) / outline.length;
  const bottom = base > 0 ? average + base : outline.reduce((a, b) => Math.min(a, b));
  const top = average + height;
  const corners = rings.flat();
  const total = corners.length;
  const vertices = [...corners.map((point) => [...point, bottom]), ...corners.map((point) => [...point, top])];

  const faces = [];
  const edges = new Set();
  let start = 0;
  for (const ring of rings) {
    const clockwise = signedArea(ring) < 0;
    for (let i = 0; i < ring.length; i++) {
      const [a, b] = [start + i, start + ((i + 1) % ring.length)];
      edges.add(`${a}/${b}`).add(`${b}/${a}`);
      const outward = clockwise === (start > 0);
      faces.push(outward ? [a, b, b + total, a + total] : [b, a, a + total, b + total]);
    }
    start += ring.length;
  }
  const triangles = triangulate(rings);
  for (let i = 0; i < triangles.length; i += 3) {
    let cap = triangles.slice(i, i + 3);
    if (signedArea(cap.map((k) => corners[k])) < 0) cap = cap.reverse();
    const face = (order, lift) => order.map((k, j) => (edges.has(`${k}/${order[(j + 1) % 3]}`) ? k + lift : -(k + lift) - 1));
    faces.push(face(cap, total), face([...cap].reverse(), 0));
  }
  return { vertices, faces };
}

function signedArea(ring) {
  return ring.reduce((sum, [x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length];
    return sum + (x - ring[0][0]) * (ny - ring[0][1]) - (nx - ring[0][0]) * (y - ring[0][1]);
  }, 0) / 2;
}

function placeModel({ collection, location, altitude, object }, site, ground) {
  const at = site.fromLngLat(location);
  const { vertices, faces } = toMesh(object);
  const up = ground(at) + altitude;
  const placed = vertices.map(([x, y, z]) => [at[0] + x, at[1] + y, up + z]);
  return { collection, at, vertices: placed, faces, hull: convexHull(placed) };
}

const fileName = ({ center: [lng, lat], width, depth }) => `citylab-site_${lat.toFixed(5)}_${lng.toFixed(5)}_${Math.round(width)}x${Math.round(depth)}m.zip`;

/** GTM and UTM differ by more than a shift, so the turn and the scale are given too. */
function describeUtm(site) {
  const [[x0, y0], [x1, y1]] = [[0, 0], [0, 1000]].map((point) => toUtm(site.toLngLat(point)));
  const turn = (Math.atan2(x1 - x0, y1 - y0) * 180) / Math.PI;
  return [
    `The same origin in UTM 15N (EPSG:32615): ${x0.toFixed(3)} E, ${y0.toFixed(3)} N`,
    `To place the drawings in UTM 15N: turn them ${Math.abs(turn).toFixed(4)} degrees ${turn < 0 ? 'counterclockwise' : 'clockwise'} around the origin, scale X and Y by ${(Math.hypot(x1 - x0, y1 - y0) / 1000).toFixed(6)}, then move the origin to that point`,
  ];
}

function describeLot(site, lot, facts) {
  if (!lot) return ['None marked'];
  const [x, y] = facts.center;
  return [
    'Layer: LOT-SELECTED',
    `Area: ${facts.area.toFixed(1)} m2, measured on the city map`,
    `Center: X ${x.toFixed(1)}, Y ${y.toFixed(1)} in the drawings`,
    ...(facts.inside ? [] : ['The lot reaches past the site rectangle. LOT-SELECTED has it whole; LOT is cut at the edge']),
    `POT zone: ${lot.zone || 'unknown'}`,
    `POT zone source: ${lot.zone ? `${lot.source || 'not given'}${lot.byHand ? ' (entered by hand, not checked by this tool)' : ''}` : 'none'}`,
    ...(lot.note ? [`POT zone note: ${lot.note}`] : []),
    ...(lot.zone && !lot.byHand ? ['POT zone status: not official. Confirm it with the Municipalidad de Guatemala before relying on it'] : []),
    `Lot outline source: ${CITY_CREDIT}. Not a legal boundary or a survey`,
  ];
}

function describe(site, options, facts, names) {
  const [lng, lat] = site.toLngLat([0, 0]);
  const { picture } = facts;
  const needsCity = (options.linework || options.objects) && !facts.cityFailed && !facts.cityEmpty;
  const creditCity = needsCity || options.lot;
  const has = (name) => names.includes(name);
  const lines = [
    'CITYLAB SITE EXPORT',
    `Created ${new Date().toISOString().slice(0, 10)}`,
    '',
    'SITE',
    `Size: ${site.width.toFixed(1)} x ${site.depth.toFixed(1)} m`,
    `Rotation of the rectangle: ${site.bearing.toFixed(1)} degrees clockwise from north`,
    'Units: meters. X is east, Y is grid north, Z is up.',
    `Drawing origin (0,0): GTM ${site.origin[0]} E, ${site.origin[1]} N (ESRI:103598), latitude ${lat.toFixed(6)}, longitude ${lng.toFixed(6)}`,
    ...(options.terrain ? [
      `Ground: ${facts.low.toFixed(1)} to ${facts.high.toFixed(1)} m above sea level`,
      facts.datum ? `Z = 0 in the drawings is ${facts.datum} m above sea level` : 'Z in the 3D drawing is meters above sea level',
      `Contours every ${options.interval} m, terrain grid ${facts.spacing.toFixed(1)} m`,
    ] : ['No terrain: everything sits on a flat plane at Z = 0']),
    ...describeUtm(site),
    '',
    'SELECTED LOT',
    ...describeLot(site, options.lot, facts.lot),
    '',
    'FILES',
    ...(has('site_3d.dxf') ? ['site_3d.dxf: the 3D model, by layer'] : []),
    ...(has('site_2d.dxf') ? ['site_2d.dxf: flat linework at Z = 0, for plans'] : []),
    ...(has('terrain_points.csv') ? ['terrain_points.csv: X,Y,Z ground points in meters, for a Revit toposolid (Toposolid, Create from Import)'] : []),
    ...(picture ? [
      'terrain_satellite.glb: the ground with the satellite image already on it, in the same position as site_3d.dxf',
      `satellite.jpg: the image alone, ${picture.columns} x ${picture.rows} pixels. It covers the site rectangle exactly: ${site.width} m wide, ${site.depth} m deep`,
      'satellite.jgw: position of the image in drawing coordinates, for programs that read world files',
    ] : []),
    '',
    'CONTENTS',
    ...Object.entries(facts.counts).map(([name, amount]) => `${name}: ${amount}`),
    '',
    'ACCURACY: FOR CONTEXT AND CONCEPT DESIGN ONLY, NOT A SURVEY',
    ...(options.terrain ? [
      '- Terrain comes from satellite radar (SRTM, about 30 m between measurements). It can include trees and roofs. The finer grid and the contours are interpolated.',
      '- The live map draws terrain 1.5 times steeper than it is. This export uses true heights.',
    ] : []),
    ...(facts.cityFailed ? ['- The maps of the Municipalidad de Guatemala did not answer, so this export has no lots or curbs, and its buildings come from OpenStreetMap only.'] : []),
    ...(facts.cityEmpty ? ['- This site is outside the maps of the Municipalidad de Guatemala, so it has no lots or curbs, and its buildings come from OpenStreetMap only.'] : []),
    ...(options.linework && needsCity ? [
      '- LOT, BLOCK, MEDIAN and CURB come from the web maps of the Municipalidad de Guatemala, which cover that municipality only. They are reference lines, not a legal boundary or a survey. Curbs are from its 2021 map.',
      '- Curves are made of short straight segments.',
    ] : []),
    ...(options.linework ? ['- The ROAD layers are street center lines from OpenStreetMap.'] : []),
    ...(options.linework || options.objects ? ['- OpenStreetMap outlines are rounded to about 0.6 m. Buildings are included whole when their center is inside the site.'] : []),
    ...(options.objects && needsCity ? [
      `- Heights from floors use ${FLOOR_HEIGHT} m per floor. The city's map counts 1, 2 and 3 floors, and gives a range above that.`,
      '- BUILDING-3D-HEIGHT-ESTIMATED: the middle of that range of floors, unless OpenStreetMap has a height. A tower can be off by many floors.',
    ] : []),
    ...(options.objects ? [
      `- BUILDING-3D-HEIGHT-ASSUMED: ${ASSUMED_HEIGHT} m, the OpenStreetMap tiles' default when nobody has mapped a height. Check both layers before use.`,
    ] : []),
    ...(picture ? [
      picture.capture
        ? `- Satellite image at the center of the site: taken ${picture.capture.date}, ${picture.capture.resolution} m per pixel at the source, position good to about ${picture.capture.accuracy} m. It can sit a few meters off the streets and outlines.`
        : '- The satellite image can sit several meters off the streets and outlines.',
      `- The image here has ${picture.pixel.toFixed(2)} m pixels. Roofs lean away from the camera and walls are not shown.`,
    ] : []),
    '',
    'CREDITS (keep with any published drawing)',
    ...(options.linework || options.objects ? ['Map data (c) OpenStreetMap contributors, ODbL, openstreetmap.org/copyright. Tiles: OpenFreeMap, (c) OpenMapTiles.'] : []),
    ...(creditCity ? [`Lots, blocks, curbs, medians and building floors: ${CITY_CREDIT}. The source maps state no license: ask DIGM before publishing or reselling this data.`] : []),
    ...(options.terrain ? ['Terrain: AWS Terrain Tiles (Mapzen), SRTM courtesy of the U.S. Geological Survey.'] : []),
    ...(picture ? [
      `Satellite image: ${CREDIT}.`,
      'Esri allows its map images in internal work and in presentations or reports for a client, with this credit on or near the image. Other uses, such as reselling the image, need permission from Esri.',
    ] : []),
  ];
  return lines.join('\r\n');
}
