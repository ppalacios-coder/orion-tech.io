// Two independent 3D building layers for the CityLab map: PXP Architecture and UFM Academic.
// The map itself is the built orion_world app, which exposes its MapLibre map as window.orionMap.
// Each collection is listed in buildings/<id>.json; the format is documented in README.md.
import {
  Box3, DirectionalLight, ExtrudeGeometry, GLTFLoader, Group, HemisphereLight, Matrix4, Mesh,
  MeshoptDecoder, MeshStandardMaterial, PerspectiveCamera, Raycaster, Scene, Shape, Vector3, Vector4,
  WebGLRenderer,
} from './vendor/three-0.188.0.min.js';

const COLLECTIONS = [
  { id: 'pxp', label: 'PXP Architecture', color: '#111111' },
  { id: 'ufm', label: 'UFM Academic', color: '#d7261e' },
];
const LAYER_ID = 'citylab-buildings';
const OSM_LAYER_ID = 'orion-3d-buildings';
const MIN_ZOOM = 13;
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6378137;
const METERS_PER_DEGREE = EARTH_CIRCUMFERENCE / 360;
const RAD = Math.PI / 180;

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const camera = new PerspectiveCamera();
const raycaster = new Raycaster();
const state = new Map(); // collection id -> { on, buildings }
let renderer = null;

const map = await mapReady();
const holder = document.getElementById('citylab-collections');
if (holder) start();

async function mapReady() {
  while (!window.orionMap) await new Promise((resolve) => setTimeout(resolve, 50));
  return window.orionMap;
}

function start() {
  COLLECTIONS.forEach(addSwitch);
  map.on('styledata', syncStyle); // the map drops added layers when the base style changes
  map.on('moveend', loadVisible);
  addTooltip();
}

// ---------- Switches ----------

function addSwitch(collection) {
  const label = document.createElement('label');
  const input = Object.assign(document.createElement('input'), { type: 'checkbox', id: `toggle-${collection.id}` });
  const swatch = Object.assign(document.createElement('span'), { className: 'swatch citylab-swatch' });
  swatch.style.background = collection.color;
  label.append(input, swatch, collection.label);
  const list = Object.assign(document.createElement('ul'), { className: 'citylab-list' });
  holder.append(label, list);

  input.addEventListener('change', async () => {
    if (!state.has(collection.id)) state.set(collection.id, { on: false, buildings: null });
    const entry = state.get(collection.id);
    entry.on = input.checked;
    if (entry.on && !entry.buildings) {
      try {
        entry.buildings = await loadCollection(collection);
      } catch (error) {
        console.error(`CityLab: ${collection.id} failed to load`, error);
        if (entry.on) list.replaceChildren(note('Could not load. Switch off and on to retry.', 'citylab-error'));
        return;
      }
    }
    renderList(list, entry);
    syncStyle();
    loadVisible();
    map.triggerRepaint();
  });
}

function note(text, className = 'muted') {
  return Object.assign(document.createElement('li'), { textContent: text, className });
}

function renderList(list, { on, buildings }) {
  if (!on) return list.replaceChildren();
  if (!buildings.length) return list.replaceChildren(note('No buildings yet'));
  list.replaceChildren(...buildings.map((building) => {
    const item = document.createElement('li');
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: building.name });
    button.addEventListener('click', () => map.flyTo({ center: building.location, zoom: 17, pitch: 60 }));
    item.append(button);
    building.listItem = item;
    if (building.failed) markFailed(building);
    return item;
  }));
}

function markFailed(building) {
  building.listItem?.append(Object.assign(document.createElement('span'), { className: 'citylab-error', textContent: ' (model failed)' }));
}

// ---------- Loading ----------

async function loadCollection(collection) {
  const url = new URL(`./buildings/${collection.id}.json`, import.meta.url);
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { buildings } = await response.json();
  return buildings.flatMap((entry) => {
    try {
      return [prepare(entry, collection, url)];
    } catch (error) {
      console.error(`CityLab: skipped "${entry.name}" in ${collection.id}.json`, error);
      return [];
    }
  });
}

function prepare(entry, collection, baseUrl) {
  const ring = entry.footprint && openRing(entry.footprint);
  if (!entry.model && !(ring && entry.height > 0)) throw new Error('needs a model, or a footprint and a height');
  const location = entry.location ?? centroid(ring);
  if (!location?.every(Number.isFinite)) throw new Error('needs a location: [longitude, latitude]');

  const scene = new Scene();
  const sun = new DirectionalLight(0xffffff, 2.2);
  sun.position.set(-0.6, 1, 0.5);
  scene.add(new HemisphereLight(0xffffff, 0x9a958a, 1.8), sun);

  const building = {
    ...entry, collection, location, scene,
    modelUrl: entry.model && new URL(entry.model, baseUrl).href,
    clip: new Matrix4(), // model meters -> clip space, updated on every frame
    hides: entry.replaces ? openRing(entry.replaces) : ring,
  };
  if (!entry.model) {
    building.object = massing(ring, location, entry.height, collection.color);
    scene.add(building.object);
    building.ready = true;
  }
  return building;
}

function loadVisible() {
  if (map.getZoom() < MIN_ZOOM) return;
  const bounds = map.getBounds();
  for (const building of activeBuildings()) {
    if (building.ready || building.loading || building.failed || !bounds.contains(building.location)) continue;
    building.loading = true;
    loadModel(building).catch((error) => {
      building.failed = true;
      console.error(`CityLab: model for "${building.name}" failed`, error);
      markFailed(building);
    });
  }
}

async function loadModel(building) {
  const { scene: model } = await loader.loadAsync(building.modelUrl);
  const [east = 0, north = 0, up = 0] = building.origin ?? [];
  model.position.set(-east, -up, north); // glTF is Y-up, with north at -Z
  const turned = new Group().add(model);
  turned.rotation.y = -(building.rotation ?? 0) * RAD; // clockwise from true north
  building.object = turned;
  building.scene.add(turned);
  building.scene.updateMatrixWorld(true);
  building.hides ??= groundRing(model, turned, building.location);
  building.ready = true;
  syncStyle();
  map.triggerRepaint();
}

const activeBuildings = () => [...state.values()].flatMap(({ on, buildings }) => (on && buildings) || []);

// For other tools on this page: the loaded buildings of the collections that are switched on.
// `object` is a three.js object in meters around `location`, already turned to true north (X east, Y up, Z south).
export const loadedBuildings = () => activeBuildings()
  .filter(({ ready }) => ready)
  .map(({ name, collection, location, altitude = 0, object }) => ({ name, collection: collection.id, location, altitude, object }));

// ---------- Geometry ----------

function openRing(ring) {
  const [first, last] = [ring[0], ring.at(-1)];
  const open = first[0] === last[0] && first[1] === last[1] ? ring.slice(0, -1) : ring;
  if (open.length < 3) throw new Error('a footprint needs at least 3 corners');
  return open;
}

const centroid = (ring) => ring && [0, 1].map((axis) => ring.reduce((sum, point) => sum + point[axis], 0) / ring.length);

const toMeters = ([lng, lat], [lng0, lat0]) => [
  (lng - lng0) * METERS_PER_DEGREE * Math.cos(lat0 * RAD),
  (lat - lat0) * METERS_PER_DEGREE,
];

const toLngLat = ([east, north], [lng0, lat0]) => [
  lng0 + east / (METERS_PER_DEGREE * Math.cos(lat0 * RAD)),
  lat0 + north / METERS_PER_DEGREE,
];

function massing(ring, location, height, color) {
  const shape = new Shape();
  ring.map((point) => toMeters(point, location)).forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
  const geometry = new ExtrudeGeometry(shape, { depth: height, bevelEnabled: false }).rotateX(-Math.PI / 2);
  return new Mesh(geometry, new MeshStandardMaterial({ color, roughness: 0.9 }));
}

// The model's bounding rectangle on the ground, turned with the model.
function groundRing(model, turned, location) {
  const rotation = turned.rotation.y;
  turned.rotation.y = 0;
  turned.updateMatrixWorld(true);
  const { min, max } = new Box3().setFromObject(model);
  turned.rotation.y = rotation;
  turned.updateMatrixWorld(true);
  return [[min.x, min.z], [max.x, min.z], [max.x, max.z], [min.x, max.z]].map(([x, z]) => {
    const corner = new Vector3(x, 0, z).applyMatrix4(turned.matrixWorld);
    return toLngLat([corner.x, -corner.z], location);
  });
}

// Pull the outline in by about 1.5 m so that neighbors sharing a wall are not hidden too.
function inset(ring) {
  const center = centroid(ring);
  const points = ring.map((point) => toMeters(point, center));
  const reach = Math.min(...points.map(([x, y]) => Math.hypot(x, y)));
  const factor = Math.max(0.5, 1 - 1.5 / reach);
  const pulled = points.map(([x, y]) => toLngLat([x * factor, y * factor], center));
  return [...pulled, pulled[0]];
}

// ---------- Map layer ----------

const layer = {
  id: LAYER_ID,
  type: 'custom',
  renderingMode: '3d',
  onAdd(_, gl) {
    renderer ??= new WebGLRenderer({ canvas: map.getCanvas(), context: gl });
    renderer.autoClear = false;
  },
  render(_, { defaultProjectionData }) {
    if (map.getZoom() < MIN_ZOOM) return;
    const world = new Matrix4().fromArray(defaultProjectionData.mainMatrix);
    for (const building of activeBuildings()) {
      if (!building.ready) continue;
      building.clip.multiplyMatrices(world, placement(building));
      aimCamera(building.clip);
      renderer.resetState();
      renderer.render(building.scene, camera);
    }
    renderer.resetState();
  },
};

// Split the combined matrix into an eye position and a projection, so that highlights follow the viewer.
function aimCamera(clip) {
  const eye = new Vector4(0, 0, 1, 0).applyMatrix4(new Matrix4().copy(clip).invert());
  camera.position.set(eye.x, eye.y, eye.z).divideScalar(eye.w);
  camera.updateMatrixWorld();
  camera.projectionMatrix.multiplyMatrices(clip, camera.matrixWorld);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

// Model meters (X east, Y up, Z south) -> Web Mercator units (0..1, Y south, Z up).
function placement({ location, altitude = 0 }) {
  const [lng, lat] = location;
  const scale = 1 / (EARTH_CIRCUMFERENCE * Math.cos(lat * RAD));
  const ground = map.queryTerrainElevation(location) ?? 0;
  const x = (180 + lng) / 360;
  const y = (180 - Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2)) / RAD) / 360;
  return new Matrix4().set(
    scale, 0, 0, x,
    0, 0, scale, y,
    0, scale, 0, (ground + altitude) * scale,
    0, 0, 0, 1,
  );
}

// Keep the custom layer in the style, and hide the OpenStreetMap buildings that a visible one replaces.
function syncStyle() {
  const style = state.size ? map.getStyle() : null;
  if (!style) return; // nothing switched on yet, or a base style is still loading
  if (!map.getLayer(LAYER_ID)) {
    const firstLabel = style.layers.find(({ type }) => type === 'symbol')?.id;
    map.addLayer(layer, firstLabel);
  }
  if (!map.getLayer(OSM_LAYER_ID)) return;
  const rings = activeBuildings()
    .filter(({ ready, hides, replaces }) => ready && hides && replaces !== false)
    .map(({ hides }) => [inset(hides)]);
  const filter = rings.length ? ['>', ['distance', { type: 'MultiPolygon', coordinates: rings }], 0] : null;
  if (JSON.stringify(map.getFilter(OSM_LAYER_ID) ?? null) !== JSON.stringify(filter)) map.setFilter(OSM_LAYER_ID, filter);
}

// ---------- Tooltip ----------

function pick({ x, y }) {
  if (map.getZoom() < MIN_ZOOM) return null;
  const { clientWidth, clientHeight } = map.getCanvas();
  const ndc = [(x / clientWidth) * 2 - 1, 1 - (y / clientHeight) * 2];
  let nearest = null;
  for (const building of activeBuildings()) {
    if (!building.ready) continue;
    const unproject = building.clip.clone().invert();
    const from = new Vector3(...ndc, -1).applyMatrix4(unproject);
    const to = new Vector3(...ndc, 1).applyMatrix4(unproject);
    raycaster.set(from, to.sub(from).normalize());
    const [hit] = raycaster.intersectObject(building.scene, true);
    if (!hit) continue;
    const depth = hit.point.applyMatrix4(building.clip).z;
    if (!nearest || depth < nearest.depth) nearest = { building, depth };
  }
  return nearest?.building ?? null;
}

function addTooltip() {
  const tip = Object.assign(document.createElement('div'), { id: 'citylab-tip', hidden: true });
  const container = map.getContainer();
  container.append(tip);

  const hide = () => {
    tip.hidden = true;
    container.classList.remove('citylab-hit');
  };
  const show = (point) => {
    const building = pick(point);
    if (!building) return hide();
    const title = Object.assign(document.createElement('strong'), { textContent: building.name });
    const lines = [
      [building.author, building.year].filter(Boolean).join(', '),
      building.status,
      building.collection.label,
    ].filter(Boolean).map((text) => Object.assign(document.createElement('div'), { className: 'muted', textContent: text }));
    tip.replaceChildren(title, ...lines);
    tip.style.transform = `translate(${point.x + 14}px, ${point.y + 14}px)`;
    tip.hidden = false;
    container.classList.add('citylab-hit');
  };

  let frame = 0;
  map.on('mousemove', ({ point }) => {
    cancelAnimationFrame(frame);
    if (!document.getElementById('toggle-hover')?.checked) return hide();
    frame = requestAnimationFrame(() => show(point));
  });
  map.on('click', ({ point }) => show(point));
  map.on('movestart', hide);
  map.getCanvas().addEventListener('mouseleave', () => {
    cancelAnimationFrame(frame);
    hide();
  });
}
