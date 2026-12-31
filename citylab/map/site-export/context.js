// Streets, buildings, water and green areas from the map's own OpenStreetMap vector tiles.
import { clipLine, cutToTile, fetchTile, joinParts, loadTiles, mercatorGrid } from './tiles.js';

const SOURCE = 'https://tiles.openfreemap.org/planet';
const ZOOM = 14;
const TOLERANCE = 2; // world units; these tiles round to one unit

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
 * Everything inside [west, south, east, north], in world units.
 * lines: [{ layer, points }], areas: [{ layer, rings }], buildings: [{ height, base, rings }], names: [{ name, points }]
 */
export async function loadContext(area) {
  const response = await fetch(SOURCE);
  if (!response.ok) throw new Error(`Map data: HTTP ${response.status}`);
  const { tiles: [template] } = await response.json();
  const tiles = await loadTiles(area, mercatorGrid(ZOOM), (x, y) => fetchTile(template.replace('{z}', ZOOM).replace('{x}', x).replace('{y}', y)));

  const [lines, names, areas, buildings] = [[], [], [], []];
  for (const tile of tiles) {
    for (const [source, layerOf] of Object.entries(LINE_LAYERS)) {
      for (const { properties, geometries } of tile.features(source, 2)) {
        const layer = layerOf(properties);
        if (layer) for (const line of geometries) for (const points of clipLine(line, tile.box)) lines.push({ layer, points });
      }
    }
    for (const { properties: { name }, geometries } of tile.features('transportation_name', 2)) {
      if (name) for (const line of geometries) for (const points of clipLine(line, tile.box)) names.push({ name, points });
    }
    for (const [source, layerOf] of Object.entries(AREA_LAYERS)) {
      for (const { properties, geometries } of tile.features(source, 3)) {
        const layer = layerOf(properties);
        if (!layer) continue;
        for (const rings of geometries) for (const part of cutToTile(rings, tile.box)) areas.push({ key: `${source}/${properties.class}`, layer, ...part });
      }
    }
    for (const { properties, geometries } of tile.features('building', 3)) {
      const { render_height: height = ASSUMED_HEIGHT, render_min_height: base = 0, hide_3d: hidden } = properties;
      if (hidden) continue; // an outline whose parts are mapped separately
      for (const rings of geometries) for (const part of cutToTile(rings, tile.box)) buildings.push({ key: `${height}/${base}`, height, base, ...part });
    }
  }
  return { lines, names, areas: joinParts(areas, TOLERANCE), buildings: joinParts(buildings, TOLERANCE) };
}
