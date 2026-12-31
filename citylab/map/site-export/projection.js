// Transverse Mercator on WGS 84, false easting 500 000 m, for the northern half of the world.
// GTM (Guatemala Transverse Mercator, ESRI:103598) and UTM 15N (EPSG:32615).
const RAD = Math.PI / 180;
const SEMI_MAJOR = 6378137;
const FLATTENING = 1 / 298.257223563;
const FALSE_EASTING = 500000;
const GTM = { meridian: -90.5, scale: 0.9998 };
const UTM_15N = { meridian: -93, scale: 0.9996 };

const n = FLATTENING / (2 - FLATTENING);
const RADIUS = (SEMI_MAJOR / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
const E = Math.sqrt(FLATTENING * (2 - FLATTENING));
const ALPHA = [n / 2 - (2 * n ** 2) / 3 + (5 * n ** 3) / 16, (13 * n ** 2) / 48 - (3 * n ** 3) / 5, (61 * n ** 3) / 240];
const BETA = [n / 2 - (2 * n ** 2) / 3 + (37 * n ** 3) / 96, n ** 2 / 48 + n ** 3 / 15, (17 * n ** 3) / 480];
const DELTA = [2 * n - (2 * n ** 2) / 3 - 2 * n ** 3, (7 * n ** 2) / 3 - (8 * n ** 3) / 5, (56 * n ** 3) / 15];

const series = (coefficients, term) => coefficients.reduce((sum, value, i) => sum + value * term(2 * (i + 1)), 0);

export const toGtm = (lngLat) => project(lngLat, GTM);
export const toUtm = (lngLat) => project(lngLat, UTM_15N);

function project([lng, lat], { meridian, scale }) {
  const sin = Math.sin(lat * RAD);
  const t = Math.sinh(Math.atanh(sin) - E * Math.atanh(E * sin));
  const lambda = (lng - meridian) * RAD;
  const xi = Math.atan2(t, Math.cos(lambda));
  const eta = Math.asinh(Math.sin(lambda) / Math.hypot(t, Math.cos(lambda)));
  return [
    FALSE_EASTING + RADIUS * scale * (eta + series(ALPHA, (k) => Math.cos(k * xi) * Math.sinh(k * eta))),
    RADIUS * scale * (xi + series(ALPHA, (k) => Math.sin(k * xi) * Math.cosh(k * eta))),
  ];
}

export function fromGtm([easting, northing]) {
  const xi = northing / (RADIUS * GTM.scale);
  const eta = (easting - FALSE_EASTING) / (RADIUS * GTM.scale);
  const xi0 = xi - series(BETA, (k) => Math.sin(k * xi) * Math.cosh(k * eta));
  const eta0 = eta - series(BETA, (k) => Math.cos(k * xi) * Math.sinh(k * eta));
  const chi = Math.asin(Math.sin(xi0) / Math.cosh(eta0));
  return [
    GTM.meridian + Math.atan2(Math.sinh(eta0), Math.cos(xi0)) / RAD,
    (chi + series(DELTA, (k) => Math.sin(k * chi))) / RAD,
  ];
}
