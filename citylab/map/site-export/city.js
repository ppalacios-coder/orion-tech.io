// Lots, blocks, curbs, medians and buildings from the public web maps of the Municipalidad de Guatemala.
import { cutToTile, degreeGrid, joinParts, loadTiles, mercatorGrid } from './tiles.js';

const SERVICES = 'https://tiles.arcgis.com/tiles/KpHXbQVRsuq80m4J/arcgis/rest/services';
const ZOOM = 16; // the sharpest level of both maps
export const CITY_CREDIT = 'Dirección de Información Geográfica Municipal (DIGM), Municipalidad de Guatemala';

const OUTLINES = { CATASTRO_PREDIOS: 'LOT', CATASTRO_MANZANAS: 'BLOCK', CATASTRO_ARRIATES: 'MEDIAN' };
// Floors by the map's own legend, as [lowest, highest]. Buildings with 0 floors are open structures and are left out.
const FLOORS = { 3: [1, 1], 4: [2, 2], 5: [3, 3], 6: [4, 19] };
// The 2021 map groups floors differently, which narrows down the 4 to 19 group.
const FLOORS_2021 = { 1: [3, 6], 2: [7, 13], 3: [14, 19], 4: [20, 31] };

/** outlines: [{ layer, rings }], buildings: [{ floors, rings }], floors2021: [{ floors, rings }], in world units. */
export async function loadCity(area) {
  const [current, older] = await Promise.all([
    loadTiles(area, mercatorGrid(ZOOM), (x, y) => `${SERVICES}/MapaBaseDatosAbiertosV1/VectorTileServer/tile/${ZOOM}/${y}/${x}.pbf`),
    loadTiles(area, degreeGrid(ZOOM), (x, y) => `${SERVICES}/MAPA_BASE_2021/VectorTileServer/tile/${ZOOM}/${y}/${x}.pbf`),
  ]);
  const collect = (tiles, source, describe, tolerance) => joinParts(tiles.flatMap((tile) => [...tile.features(source, 3)].flatMap(({ properties, geometries }) => {
    const shape = describe(properties);
    return shape ? geometries.flatMap((rings) => cutToTile(rings, tile.box).map((part) => ({ ...shape, ...part }))) : [];
  })), tolerance);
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
