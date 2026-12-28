// Turns the PXP and UFM models shown on the map into plain meshes.

/** Vertices in meters around the building's location (east, north, up) and triangles. */
export function toMesh(object) {
  object.updateWorldMatrix(true, true);
  const vertices = [];
  const faces = [];
  const known = new Map();
  const vertexIndex = (point) => {
    const key = point.map((value) => Math.round(value * 1000)).join();
    if (!known.has(key)) known.set(key, vertices.push(point) - 1);
    return known.get(key);
  };
  object.traverseVisible((mesh) => {
    const position = mesh.isMesh && mesh.geometry.getAttribute('position');
    if (!position) return;
    const order = mesh.geometry.getIndex();
    const count = order ? order.count : position.count;
    const matrices = mesh.isInstancedMesh
      ? Array.from({ length: mesh.count }, (_, i) => multiply(mesh.matrixWorld.elements, mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16)))
      : [mesh.matrixWorld.elements];
    for (const m of matrices) {
      const point = (i) => {
        const k = order ? order.getX(i) : i;
        const [x, y, z] = [position.getX(k), position.getY(k), position.getZ(k)];
        const east = m[0] * x + m[4] * y + m[8] * z + m[12];
        const up = m[1] * x + m[5] * y + m[9] * z + m[13];
        const south = m[2] * x + m[6] * y + m[10] * z + m[14];
        return vertexIndex([east, -south, up]);
      };
      for (let i = 0; i + 2 < count; i += 3) {
        const face = [point(i), point(i + 1), point(i + 2)];
        if (new Set(face).size === 3) faces.push(face);
      }
    }
  });
  return { vertices, faces };
}

function multiply(a, b) {
  return Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + (i % 4)] * b[(i >> 2) * 4 + k], 0));
}

export function convexHull(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list) => list.reduce((hull, point) => {
    while (hull.length > 1) {
      const [[ax, ay], [bx, by]] = hull.slice(-2);
      if ((bx - ax) * (point[1] - ay) - (by - ay) * (point[0] - ax) > 0) break;
      hull.pop();
    }
    hull.push(point);
    return hull;
  }, []);
  return [...half(sorted).slice(0, -1), ...half(sorted.reverse()).slice(0, -1)];
}
