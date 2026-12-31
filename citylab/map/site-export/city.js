// Lots, blocks, curbs, medians and buildings from the public web maps of the Municipalidad de Guatemala.
import { contains } from './shapes.js';
import { cutToTile, degreeGrid, fetchTile, fromWorld, joinParts, loadTiles, mercatorGrid, ringArea, toWorld } from './tiles.js';

const SERVICES = 'https://tiles.arcgis.com/tiles/KpHXbQVRsuq80m4J/arcgis/rest/services';
const ZOOM = 16; // the sharpest level of both maps
export const CITY_CREDIT = 'Dirección de Información Geográfica Municipal (DIGM), Municipalidad de Guatemala';

const OUTLINES = { CATASTRO_PREDIOS: 'LOT', CATASTRO_MANZANAS: 'BLOCK', CATASTRO_ARRIATES: 'MEDIAN' };
// Floors by the map's own legend, as [lowest, highest]. Buildings with 0 floors are open structures and are left out.
const FLOORS = { 3: [1, 1], 4: [2, 2], 5: [3, 3], 6: [4, 19] };
// The 2021 map groups floors differently, which narrows down the 4 to 19 group.
const FLOORS_2021 = { 1: [3, 6], 2: [7, 13], 3: [14, 19], 4: [20, 31] };

const currentTiles = (area) => loadTiles(area, mercatorGrid(ZOOM), (x, y) => fetchTile(`${SERVICES}/MapaBaseDatosAbiertosV1/VectorTileServer/tile/${ZOOM}/${y}/${x}.pbf`));

/** Whole polygons of one source layer. `describe` gives their fields, or nothing to leave one out. */
function collect(tiles, source, describe, tolerance) {
  return joinParts(tiles.flatMap((tile) => [...tile.features(source, 3)].flatMap(({ properties, geometries }) => {
    const shape = describe(properties);
    return shape ? geometries.flatMap((rings) => cutToTile(rings, tile.box).map((part) => ({ ...shape, ...part }))) : [];
  })), tolerance);
}

/** The city's lot at a point, as rings of [lng, lat], or null when there is none. */
export async function lotAt([lng, lat]) {
  const at = toWorld([lng, lat]);
  for (const reach of [0.003, 0.02]) { // degrees; most lots fit in the first try
    const area = [lng - reach, lat - reach, lng + reach, lat + reach];
    const lots = collect(await currentTiles(area), 'CATASTRO_PREDIOS', () => ({ key: 'LOT' }), 0.5)
      .filter(({ rings }) => contains(rings[0], at) && !rings.slice(1).some((hole) => contains(hole, at)))
      .sort((one, other) => ringArea(one.rings[0]) - ringArea(other.rings[0]));
    if (!lots.length) return null;
    const rings = lots[0].rings.map((ring) => ring.map(fromWorld));
    // A lot that leaves the area read so far is not complete yet.
    if (rings[0].every(([x, y]) => x > area[0] && x < area[2] && y > area[1] && y < area[3])) return rings;
  }
  throw new Error('This lot is larger than 4 km');
}

/** outlines: [{ layer, rings }], buildings: [{ floors, rings }], floors2021: [{ floors, rings }], in world units. */
export async function loadCity(area) {
  const [current, older] = await Promise.all([
    currentTiles(area),
    loadTiles(area, degreeGrid(ZOOM), (x, y) => fetchTile(`${SERVICES}/MAPA_BASE_2021/VectorTileServer/tile/${ZOOM}/${y}/${x}.pbf`)),
  ]);
  const byFloors = (table) => ({ _symbol: symbol }) => table[symbol] && { key: symbol, floors: table[symbol] };

  return {
    outlines: [
      ...Object.entries(OUTLINES).flatMap(([source, layer]) => collect(current, source, () => ({ key: layer, layer }), 0.5)),
      ...collect(older, 'Banquetas', () => ({ key: 'CURB', layer: 'CURB' }), 1),
    ],
    buildings: collect(current, 'construcciones', byFloors(FLOORS), 0.5),
    floors2021: collect(older, 'Construcciones', byFloors(FLOORS_2021), 1),
  };
}
