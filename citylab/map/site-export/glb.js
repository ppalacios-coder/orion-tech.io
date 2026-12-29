// Writes a binary glTF file with one mesh and one JPEG laid on it.

/** vertices: [east, north, up] in meters; uvs: [0..1 from the left, 0..1 from the top] of the image. */
export function texturedMesh({ vertices, faces, uvs, jpeg }) {
  // glTF is Y-up, with north at -Z.
  const positions = new Float32Array(vertices.flatMap(([x, y, z]) => [x, z, -y]));
  const indices = new Uint32Array(faces.flat());
  const parts = [positions, new Float32Array(normals(vertices, faces).flatMap(([x, y, z]) => [x, z, -y])), new Float32Array(uvs.flat()), indices, jpeg]
    .map((data) => new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  let offset = 0;
  const bufferViews = parts.map(({ length }) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: length };
    offset += pad(length);
    return view;
  });
  const range = (pick) => [0, 1, 2].map((axis) => {
    let value = positions[axis];
    for (let i = axis; i < positions.length; i += 3) value = pick(value, positions[i]);
    return value;
  });
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0', generator: 'CityLab site export' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'Terrain with satellite image' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: 'Satellite', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ wrapS: 33071, wrapT: 33071 }],
    images: [{ bufferView: 4, mimeType: 'image/jpeg', name: 'satellite' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertices.length, type: 'VEC3', min: range(Math.min), max: range(Math.max) },
      { bufferView: 1, componentType: 5126, count: vertices.length, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: vertices.length, type: 'VEC2' },
      { bufferView: 3, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
    bufferViews,
    buffers: [{ byteLength: offset }],
  }));

  const glb = new Uint8Array(12 + 8 + pad(json.length) + 8 + offset);
  const header = new DataView(glb.buffer);
  [0x46546c67, 2, glb.length, pad(json.length), 0x4e4f534a].forEach((value, i) => header.setUint32(i * 4, value, true));
  glb.fill(0x20, 20, 20 + pad(json.length)).set(json, 20);
  const body = 20 + pad(json.length);
  header.setUint32(body, offset, true);
  header.setUint32(body + 4, 0x004e4942, true);
  parts.forEach((part, i) => glb.set(part, body + 8 + bufferViews[i].byteOffset));
  return glb;
}

const pad = (length) => Math.ceil(length / 4) * 4;

function normals(vertices, faces) {
  const sums = vertices.map(() => [0, 0, 0]);
  for (const face of faces) {
    const [a, b, c] = face.map((i) => vertices[i]);
    const [p, q] = [b, c].map((point) => point.map((value, axis) => value - a[axis]));
    const cross = [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    for (const i of face) cross.forEach((value, axis) => { sums[i][axis] += value; });
  }
  return sums.map((sum) => sum.map((value) => value / Math.hypot(...sum)));
}
