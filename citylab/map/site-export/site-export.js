// "Export site": draw a rectangle on the map and download its terrain, linework and 3D buildings.
import { lotAt } from './city.js';
import { createSite, exportSite, lotArea } from './export.js';
import { fromGtm, toGtm } from './projection.js';
import { POT_SOURCE, zonesOf } from './pot.js';
import { contains } from './shapes.js';

const SOURCE = 'citylab-site';
const LOT_SOURCE = 'citylab-lot';
const LOT_MARGIN = 100; // meters around a marked lot when there is no rectangle yet
const POT_MAP = 'https://pot.muniguate.com/mapa.php';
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
    <button type="button" class="site-lot" aria-pressed="false">Mark a lot</button>
    <fieldset class="site-lot-facts" hidden>
      <p><strong class="site-lot-area"></strong> <button type="button" class="site-unmark">Remove</button></p>
      <label>POT zone
        <select name="zone"><option value="">Unknown</option>${['G0', 'G1', 'G2', 'G3', 'G4', 'G5'].map((zone) => `<option>${zone}</option>`).join('')}</select>
        <a href="${POT_MAP}" target="_blank" rel="noopener">City map</a>
      </label>
      <label>Source <input name="zoneSource" type="text" maxlength="200" placeholder="Document and date" disabled></label>
      <p class="site-zone-note muted"></p>
    </fieldset>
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
  const [markLot, lotFacts, lotSize, unmark, zoneNote] = ['.site-lot', '.site-lot-facts', '.site-lot-area', '.site-unmark', '.site-zone-note'].map(find);
  const { width, depth, terrain, linework, objects, satellite, interval, fromZero, zone, zoneSource } = panel.elements;
  const canvas = map.getCanvasContainer();
  let site = null;
  let lot = null; // rings of [lng, lat]
  let lookup = null; // { source, note } while the zone is the one read from Umbral's map
  let start = null; // the first corner, while dragging
  let busy = false;

  const say = (message, error = false) => {
    status.textContent = message;
    status.classList.toggle('site-error', error);
  };

  function refresh() {
    const chosen = terrain.checked || linework.checked || objects.checked || satellite.checked;
    download.disabled = busy || !site || !chosen;
    clear.disabled = busy || !(site || lot);
    markLot.disabled = busy;
    zoneSource.disabled = !zone.value;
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

  function setLot(rings) {
    lot = rings;
    lotFacts.hidden = !lot;
    lookup = null; // the zone belongs to the lot marked before
    zone.value = zoneSource.value = zoneNote.textContent = '';
    if (lot) lotSize.textContent = `Lot of ${Math.round(lotArea(lot.map((ring) => ring.map(toGtm)))).toLocaleString('en-US')} m²`;
    show();
    refresh();
  }

  function show() {
    const drawLayer = (source, rings, opacity) => {
      const data = { type: 'FeatureCollection', features: rings ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: rings } }] : [] };
      if (map.getSource(source)) return map.getSource(source).setData(data);
      if (!rings || !map.getStyle()) return;
      map.addSource(source, { type: 'geojson', data });
      map.addLayer({ id: `${source}-fill`, type: 'fill', source, paint: { 'fill-color': '#d7261e', 'fill-opacity': opacity } });
      map.addLayer({ id: `${source}-line`, type: 'line', source, paint: { 'line-color': '#d7261e', 'line-width': 2 } });
    };
    drawLayer(SOURCE, site && [[...site.corners, site.corners[0]].map(site.toLngLat)], 0.08);
    drawLayer(LOT_SOURCE, lot && lot.map((ring) => [...ring, ring[0]]), 0.35);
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
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (armed()) arm(false);
    if (marking()) armLot(false);
  });

  function swallowClick() {
    const stop = (event) => event.stopPropagation();
    canvas.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => canvas.removeEventListener('click', stop, true), 50);
  }

  // ---------- Marking a lot ----------

  let pressed = null;
  const marking = () => markLot.getAttribute('aria-pressed') === 'true';
  function armLot(on) {
    markLot.setAttribute('aria-pressed', String(on));
    markLot.textContent = on ? 'Click a lot (Esc to cancel)' : 'Mark a lot';
    canvas.classList.toggle('site-marking', on);
  }

  // The map can still be moved while marking, so only a press that stays in place counts.
  canvas.addEventListener('pointerdown', ({ clientX, clientY }) => { pressed = [clientX, clientY]; }, true);
  canvas.addEventListener('click', async (event) => {
    if (!marking()) return;
    own(event);
    if (pressed && Math.hypot(event.clientX - pressed[0], event.clientY - pressed[1]) > 5) return;
    const at = lngLatAt(event);
    armLot(false);
    busy = true;
    refresh();
    say('Looking for the lot…');
    try {
      const rings = await lotAt(at);
      if (!rings) return say('The city map has no lot there. It covers the Municipalidad de Guatemala only.', true);
      setLot(rings);
      await fillZone(rings);
      if (!site) setSite(around(rings[0]));
      const whole = rings[0].every((point) => site.includes(site.fromLngLat(point)));
      say(whole ? '' : 'The lot reaches past the rectangle. It is exported whole anyway.');
    } catch (error) {
      console.error('CityLab: the lot could not be read', error);
      say('The city map did not answer. Try again.', true);
    } finally {
      busy = false;
      refresh();
    }
  }, true);

  async function fillZone(rings) {
    let zones;
    try {
      zones = await zonesOf(rings);
    } catch (error) {
      console.error("CityLab: Umbral's map is not available", error);
      zoneNote.textContent = "Umbral's map did not answer. Choose the zone by hand, or leave it unknown.";
      return;
    }
    const shares = zones.map(({ zone: name, share }) => `${name} on ${Math.round(share * 100)}%`).join(', ');
    if (zones.length === 1) {
      zone.value = zones[0].zone;
      zoneSource.value = 'Umbral, Mapa POT (unofficial)';
      zoneNote.textContent = "Read from Umbral's map. Unofficial, and without PLOTs. Confirm it with the city.";
      lookup = { source: `${POT_SOURCE}. Read ${new Date().toISOString().slice(0, 10)}` };
    } else if (zones.length) {
      zoneNote.textContent = `Umbral's map has more than one zone here: ${shares}. Choose one by hand.`;
      lookup = { note: `Umbral's unofficial map has more than one zone on this lot: ${shares}` };
    } else {
      zoneNote.textContent = "Umbral's map has no zone for this lot. Choose it by hand, or leave it unknown.";
      lookup = { note: "Umbral's unofficial map has no zone for this lot" };
    }
  }

  function around(ring) {
    const points = ring.map(toGtm);
    const [[left, right], [low, high]] = [0, 1].map((axis) => points.map((point) => point[axis])).map((values) => [Math.min(...values), Math.max(...values)]);
    const side = Math.min(MAX_SIDE, Math.ceil((Math.max(right - left, high - low) + 2 * LOT_MARGIN) / 10) * 10);
    return { center: fromGtm([(left + right) / 2, (low + high) / 2]), width: side, depth: side, bearing: 0 };
  }

  markLot.addEventListener('click', () => {
    arm(false);
    armLot(!marking());
  });
  // A zone chosen by hand has its own source.
  zone.addEventListener('change', () => {
    zoneSource.value = '';
    if (lookup) lookup.source = null;
    zoneNote.textContent = '';
  });
  zoneSource.addEventListener('input', () => { if (lookup) lookup.source = null; });
  unmark.addEventListener('click', () => setLot(null));

  // ---------- Panel ----------

  toggle.addEventListener('click', () => {
    body.hidden = !body.hidden;
    toggle.setAttribute('aria-expanded', String(!body.hidden));
    if (body.hidden) {
      arm(false);
      armLot(false);
    } else if (!site) say(HINT);
  });
  draw.addEventListener('click', () => {
    armLot(false);
    arm(!armed());
  });
  clear.addEventListener('click', () => {
    setLot(null);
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

  const lotOnSite = () => {
    const ring = lot[0].map(site.fromLngLat);
    return ring.some(site.includes) || site.corners.some((corner) => contains(ring, corner));
  };

  download.addEventListener('click', async () => {
    if (lot && !lotOnSite()) return say('The marked lot is outside the rectangle. Move the rectangle, or mark another lot.', true);
    busy = true;
    refresh();
    say('Preparing the files…');
    try {
      const options = { terrain: terrain.checked, linework: linework.checked, objects: objects.checked, satellite: satellite.checked, interval: Number(interval.value), fromZero: fromZero.checked, lot: lot && { rings: lot, zone: zone.value, source: lookup?.source ?? zoneSource.value.replace(/\s+/g, ' ').trim(), byHand: !lookup?.source, note: lookup?.note } };
      const { blob, name, counts, cityFailed, cityEmpty, largest } = await exportSite(site, options, options.objects ? await getModels() : []);
      const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      const unsure = (counts['3D buildings with an assumed height'] ?? 0) + (counts['3D buildings with a height estimated from a range of floors'] ?? 0);
      say([
        'Downloaded.',
        lot && !zone.value && 'The POT zone of the lot is marked as unknown.',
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
