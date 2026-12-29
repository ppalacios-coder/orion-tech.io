// "Export site": draw a rectangle on the map and download its terrain, linework and 3D buildings.
import { createSite, exportSite } from './export.js';
import { toGtm } from './projection.js';

const SOURCE = 'citylab-site';
const MIN_SIDE = 20;
const MAX_SIDE = 3000;

const PANEL = `
  <button type="button" class="site-toggle" aria-expanded="false" aria-controls="site-body">Export site</button>
  <div id="site-body" hidden>
    <button type="button" class="site-draw" aria-pressed="false">Draw rectangle</button>
    <div class="site-size">
      <label>Width <input name="width" type="number" min="${MIN_SIDE}" max="${MAX_SIDE}" step="any" inputmode="decimal"> m</label>
      <label>Depth <input name="depth" type="number" min="${MIN_SIDE}" max="${MAX_SIDE}" step="any" inputmode="decimal"> m</label>
    </div>
    <label><input name="terrain" type="checkbox" checked> Terrain and contours</label>
    <label><input name="linework" type="checkbox" checked> Lots, curbs and linework</label>
    <label><input name="objects" type="checkbox" checked> 3D buildings</label>
    <label><input name="satellite" type="checkbox"> Satellite image</label>
    <label class="site-row">Contour every
      <select name="interval"><option value="1">1 m</option><option value="2">2 m</option><option value="5" selected>5 m</option><option value="10">10 m</option></select>
    </label>
    <label><input name="fromZero" type="checkbox"> Lowest ground at Z = 0</label>
    <div class="site-actions">
      <button type="button" class="site-download" disabled>Download</button>
      <button type="button" class="site-clear" disabled>Clear</button>
    </div>
    <p class="site-status muted" role="status"></p>
    <p class="site-credit muted">Lots, curbs and floors: Municipalidad de Guatemala (DIGM). Reference only, not a legal boundary.</p>
  </div>`;
const HINT = 'Draw a rectangle, or type a width and depth to place one in the middle of the view.';

const clamp = (value) => Math.min(MAX_SIDE, Math.max(MIN_SIDE, value));

export function initSiteExport(map, { getModels = () => [] } = {}) {
  const panel = Object.assign(document.createElement('form'), { id: 'site-export', className: 'panel', innerHTML: PANEL });
  document.body.append(panel);
  const find = (selector) => panel.querySelector(selector);
  const [toggle, body, draw, download, clear, status] = ['.site-toggle', '#site-body', '.site-draw', '.site-download', '.site-clear', '.site-status'].map(find);
  const { width, depth, terrain, linework, objects, satellite, interval, fromZero } = panel.elements;
  const canvas = map.getCanvasContainer();
  let site = null;
  let start = null; // the first corner, while dragging
  let busy = false;

  const say = (message, error = false) => {
    status.textContent = message;
    status.classList.toggle('site-error', error);
  };

  function refresh() {
    const chosen = terrain.checked || linework.checked || objects.checked || satellite.checked;
    download.disabled = busy || !site || !chosen;
    clear.disabled = busy || !site;
    interval.disabled = fromZero.disabled = !terrain.checked;
  }

  function setSite(next) {
    site = next && createSite(next);
    if (site) {
      width.value = site.width;
      depth.value = site.depth;
    }
    show();
    refresh();
  }

  function show() {
    const ring = site ? [...site.corners, site.corners[0]].map(site.toLngLat) : [];
    const data = { type: 'FeatureCollection', features: site ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }] : [] };
    const source = map.getSource(SOURCE);
    if (source) return source.setData(data);
    if (!site || !map.getStyle()) return;
    map.addSource(SOURCE, { type: 'geojson', data });
    map.addLayer({ id: `${SOURCE}-fill`, type: 'fill', source: SOURCE, paint: { 'fill-color': '#d7261e', 'fill-opacity': 0.08 } });
    map.addLayer({ id: `${SOURCE}-line`, type: 'line', source: SOURCE, paint: { 'line-color': '#d7261e', 'line-width': 2 } });
  }
  map.on('style.load', show); // changing the base style drops added layers

  // ---------- Drawing ----------

  function arm(on) {
    draw.setAttribute('aria-pressed', String(on));
    draw.textContent = on ? 'Drag on the map (Esc to cancel)' : 'Draw rectangle';
    canvas.classList.toggle('site-drawing', on);
    start = null;
  }
  const armed = () => draw.getAttribute('aria-pressed') === 'true';

  const lngLatAt = ({ clientX, clientY }) => {
    const box = map.getCanvas().getBoundingClientRect();
    return map.unproject([clientX - box.left, clientY - box.top]).toArray();
  };

  function rectangle(from, to) {
    const bearing = map.getBearing();
    const [[ax, ay], [bx, by]] = [toGtm(from), toGtm(to)];
    const [dx, dy] = [bx - ax, by - ay];
    const [cos, sin] = [Math.cos((bearing * Math.PI) / 180), Math.sin((bearing * Math.PI) / 180)];
    const [u, v] = [dx * cos - dy * sin, dx * sin + dy * cos];
    if (Math.abs(u) < MIN_SIDE || Math.abs(v) < MIN_SIDE) return null;
    const [w, d] = [u, v].map((side) => Math.min(MAX_SIDE, Math.round(Math.abs(side))));
    // Measured from the first corner, so the far side stops at the limit.
    const corner = createSite({ center: from, width: 1, depth: 1, bearing });
    const center = corner.toLngLat(corner.fromAxes([(Math.sign(u) * w) / 2, (Math.sign(v) * d) / 2]));
    return { center, width: w, depth: d, bearing };
  }

  // Capture phase: while drawing, the map must not pan, zoom or open popups.
  const own = (event) => { event.preventDefault(); event.stopPropagation(); };
  canvas.addEventListener('pointerdown', (event) => {
    if (!armed()) return;
    own(event);
    if (!event.isPrimary || event.button !== 0) return;
    start = lngLatAt(event);
    canvas.setPointerCapture(event.pointerId);
  }, true);
  canvas.addEventListener('pointermove', (event) => {
    if (!start || !event.isPrimary) return;
    own(event);
    const next = rectangle(start, lngLatAt(event));
    if (!next) return;
    setSite(next);
    say(next.width === MAX_SIDE || next.depth === MAX_SIDE ? `Each side stops at ${MAX_SIDE / 1000} km.` : '');
  }, true);
  canvas.addEventListener('pointerup', (event) => {
    if (!start || !event.isPrimary) return;
    own(event);
    const next = rectangle(start, lngLatAt(event));
    if (!next) {
      start = null;
      return say(`Drag a larger rectangle: each side needs at least ${MIN_SIDE} m.`, true);
    }
    setSite(next);
    swallowClick();
    arm(false);
  }, true);
  canvas.addEventListener('pointercancel', () => { start = null; }, true);
  for (const type of ['mousedown', 'touchstart', 'touchmove']) {
    canvas.addEventListener(type, (event) => { if (armed()) own(event); }, { capture: true, passive: false });
  }
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && armed()) arm(false); });

  function swallowClick() {
    const stop = (event) => event.stopPropagation();
    canvas.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => canvas.removeEventListener('click', stop, true), 50);
  }

  // ---------- Panel ----------

  toggle.addEventListener('click', () => {
    body.hidden = !body.hidden;
    toggle.setAttribute('aria-expanded', String(!body.hidden));
    if (body.hidden) arm(false);
    else if (!site) say(HINT);
  });
  draw.addEventListener('click', () => arm(!armed()));
  clear.addEventListener('click', () => {
    setSite(null);
    width.value = depth.value = '';
    say(HINT);
  });
  for (const input of [width, depth]) {
    input.addEventListener('change', () => {
      const [w, d] = [width, depth].map(({ valueAsNumber }) => valueAsNumber);
      if (!(w > 0 && d > 0)) return;
      const { center, bearing } = site ?? { center: map.getCenter().toArray(), bearing: map.getBearing() };
      setSite({ center, bearing, width: clamp(w), depth: clamp(d) });
      say(clamp(w) !== w || clamp(d) !== d ? `Each side must be ${MIN_SIDE} m to ${MAX_SIDE / 1000} km.` : '');
    });
  }
  panel.addEventListener('change', refresh);
  panel.addEventListener('submit', (event) => event.preventDefault());

  download.addEventListener('click', async () => {
    busy = true;
    refresh();
    say('Preparing the files…');
    try {
      const options = { terrain: terrain.checked, linework: linework.checked, objects: objects.checked, satellite: satellite.checked, interval: Number(interval.value), fromZero: fromZero.checked };
      const { blob, name, counts, cityFailed, cityEmpty, largest } = await exportSite(site, options, options.objects ? await getModels() : []);
      const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      const unsure = (counts['3D buildings with an assumed height'] ?? 0) + (counts['3D buildings with a height estimated from a range of floors'] ?? 0);
      say([
        'Downloaded.',
        cityFailed && 'The city maps did not answer, so there are no lots or curbs.',
        cityEmpty && 'This site is outside the city maps, so there are no lots or curbs.',
        largest > 150e6 && `The 3D drawing is ${Math.round(largest / 1e6)} MB once unzipped. Draw a smaller site if your program is slow.`,
        unsure && `${unsure} building parts have an estimated or assumed height, on their own layers.`,
      ].filter(Boolean).join(' '));
    } catch (error) {
      console.error('CityLab: site export failed', error);
      say('The export failed. Check your connection and try again.', true);
    } finally {
      busy = false;
      refresh();
    }
  });
  refresh();
}

async function start() {
  while (!window.orionMap) await new Promise((resolve) => setTimeout(resolve, 50));
  initSiteExport(window.orionMap, {
    getModels: async () => {
      try {
        return (await import('../citylab-buildings.js')).loadedBuildings();
      } catch (error) {
        console.error('CityLab: PXP and UFM models are not available', error);
        return [];
      }
    },
  });
}
start();
