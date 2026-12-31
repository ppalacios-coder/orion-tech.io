// The POT zone of a lot, read from Umbral's public map. Unofficial: the city publishes no zone data by lot.
import { cutToTile, loadTiles, mercatorGrid, ringArea, toWorld } from './tiles.js';
import { polygonClipping } from './vendor/geo-tools.min.js';
import { PMTiles } from './vendor/pmtiles.min.js';

const LOTS = 'https://mapa-pot.umbralgt.com/predios.pmtiles';
const ZOOM = 16;
const SMALLEST_SHARE = 0.05; // less than this is outlines that do not line up
const LEAST_COVER = 0.5;
export const POT_SOURCE = "Umbral, Mapa POT (mapa-pot.umbralgt.com). Unofficial: a private map of the city's 2008 POT and later changes, without PLOTs, partial plans or later resolutions";

let archive;

/**
 * rings: a lot as rings of [lng, lat].
 * Returns [{ zone, share }], largest first; share is the part of the lot in that zone. Empty when the map has no answer.
 */
export async function zonesOf(rings) {
  archive ??= new PMTiles(LOTS);
  const [lngs, lats] = [0, 1].map((axis) => rings[0].map((point) => point[axis]));
  const area = [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
  const tiles = await loadTiles(area, mercatorGrid(ZOOM), async (x, y) => (await archive.getZxy(ZOOM, x, y))?.data);

  const lot = rings.map((ring) => ring.map(toWorld));
  const total = areaOf([lot]);
  const pieces = new Map();
  for (const tile of tiles) {
    for (const { properties: { zona_g: zone }, geometries } of tile.features('predios', 3)) {
      if (!/^G[0-5]$/.test(zone)) continue;
      for (const { rings: part } of geometries.flatMap((polygon) => cutToTile(polygon, tile.box))) {
        const shared = polygonClipping.intersection([lot], [part]);
        if (shared.length) pieces.set(zone, [...(pieces.get(zone) ?? []), shared]);
      }
    }
  }
  // Joined first, because the map has some lots twice.
  const zones = [...pieces].map(([zone, shared]) => ({ zone, share: areaOf(polygonClipping.union(...shared)) / total }))
    .filter(({ share }) => share > SMALLEST_SHARE)
    .sort((one, other) => other.share - one.share);
  return zones.reduce((sum, { share }) => sum + share, 0) < LEAST_COVER ? [] : zones;
}

const areaOf = (polygons) => polygons.reduce((sum, polygon) => sum + polygon.reduce((rest, ring, i) => rest + (i ? -1 : 1) * ringArea(ring), 0), 0);
