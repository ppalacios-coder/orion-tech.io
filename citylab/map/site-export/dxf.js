// Writes AutoCAD 2000 DXF drawings (meters) that AutoCAD, Rhino and Revit can import.
import { FIRST_HANDLE, HEAD, MODEL_SPACE, TAIL } from './dxf-template.js';

const MAX_POLYFACE = 32000; // vertex numbers in a polyface mesh are 16-bit

const number = (value) => String(Math.round(value * 1000) / 1000 || 0);
const text = (value) => [...value.replace(/[\r\n]+/g, ' ')]
  .map((char) => (char > '~' ? [...Array(char.length)].map((_, i) => `\\U+${char.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}`).join('') : char))
  .join('');

export class Dxf {
  #parts = [];
  #next = FIRST_HANDLE;

  #entity(type, layer, subclasses, data, owner = MODEL_SPACE) {
    const handle = (this.#next++).toString(16).toUpperCase();
    const markers = subclasses.map((name) => `100\n${name}\n`).join('');
    this.#parts.push(`0\n${type}\n5\n${handle}\n330\n${owner}\n100\nAcDbEntity\n8\n${layer}\n${markers}${data}`);
    return handle;
  }

  /** Flat polyline at elevation 0. */
  polyline2d(layer, points, closed = false) {
    const vertices = points.map(([x, y]) => `10\n${number(x)}\n20\n${number(y)}\n`).join('');
    this.#entity('LWPOLYLINE', layer, ['AcDbPolyline'], `90\n${points.length}\n70\n${closed ? 1 : 0}\n${vertices}`);
  }

  polyline3d(layer, points, closed = false) {
    const owner = this.#entity('POLYLINE', layer, ['AcDb3dPolyline'], `66\n1\n10\n0\n20\n0\n30\n0\n70\n${closed ? 9 : 8}\n`);
    for (const point of points) this.#vertex(layer, ['AcDbVertex', 'AcDb3dPolylineVertex'], point, 32);
    this.#entity('SEQEND', layer, [], '', owner);
  }

  #vertex(layer, subclasses, [x, y, z], flags, rest = '') {
    this.#entity('VERTEX', layer, subclasses, `10\n${number(x)}\n20\n${number(y)}\n30\n${number(z)}\n70\n${flags}\n${rest}`);
  }

  text(layer, [x, y], height, value, degrees = 0) {
    this.#entity('TEXT', layer, ['AcDbText'],
      `10\n${number(x)}\n20\n${number(y)}\n30\n0\n40\n${number(height)}\n1\n${text(value)}\n50\n${number(degrees)}\n100\nAcDbText\n`);
  }

  /**
   * Mesh of triangles or quads. A face is a list of vertex indexes; a negative
   * index -(i + 1) marks the edge that starts at vertex i as hidden.
   */
  mesh(layer, vertices, faces) {
    if (vertices.length <= MAX_POLYFACE && faces.length <= MAX_POLYFACE) return this.#polyface(layer, vertices, faces);
    let used = new Map();
    let chunk = [];
    const flush = () => {
      if (chunk.length) this.#polyface(layer, [...used.keys()].map((i) => vertices[i]), chunk);
      used = new Map();
      chunk = [];
    };
    for (const face of faces) {
      if (used.size + face.length > MAX_POLYFACE || chunk.length >= MAX_POLYFACE) flush();
      chunk.push(face.map((index) => {
        const vertex = index < 0 ? -index - 1 : index;
        if (!used.has(vertex)) used.set(vertex, used.size);
        return index < 0 ? -used.get(vertex) - 1 : used.get(vertex);
      }));
    }
    flush();
  }

  #polyface(layer, vertices, faces) {
    const owner = this.#entity('POLYLINE', layer, ['AcDbPolyFaceMesh'],
      `66\n1\n10\n0\n20\n0\n30\n0\n70\n64\n71\n${vertices.length}\n72\n${faces.length}\n`);
    for (const vertex of vertices) this.#vertex(layer, ['AcDbVertex', 'AcDbPolyFaceMeshVertex'], vertex, 192);
    for (const face of faces) {
      const corners = face.map((index, i) => `${71 + i}\n${index < 0 ? index : index + 1}\n`).join('');
      this.#vertex(layer, ['AcDbFaceRecord'], [0, 0, 0], 128, corners);
    }
    this.#entity('SEQEND', layer, [], '', owner);
  }

  toString() {
    return [HEAD.replace('{{HANDSEED}}', this.#next.toString(16).toUpperCase()), ...this.#parts, TAIL].join('');
  }
}
