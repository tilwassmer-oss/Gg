import * as THREE from 'three';

/** Wall bracket: L-profile (vertical plate against the wall + horizontal arm), extruded 20 mm. */
export function exampleBracket(): Float32Array {
  // profile in the x-z plane, CCW
  const P: [number, number][] = [[0, 0], [6, 0], [6, 34], [60, 34], [60, 40], [0, 40]];
  const depth = 20;
  const tris = THREE.ShapeUtils.triangulateShape(P.map(([x, z]) => new THREE.Vector2(x, z)), []);
  const out: number[] = [];
  const v = (x: number, y: number, z: number) => out.push(x, y, z);
  // caps: y = 0 (normal -y) and y = depth (normal +y). Profile is CCW in (x,z); with y the
  // normal of (x,z)-CCW polygon is -y, so y=0 cap keeps the order.
  for (const [a, b, c] of tris) {
    v(P[a][0], 0, P[a][1]); v(P[b][0], 0, P[b][1]); v(P[c][0], 0, P[c][1]);
    v(P[a][0], depth, P[a][1]); v(P[c][0], depth, P[c][1]); v(P[b][0], depth, P[b][1]);
  }
  for (let i = 0; i < P.length; i++) {
    const [x0, z0] = P[i], [x1, z1] = P[(i + 1) % P.length];
    v(x0, 0, z0); v(x1, depth, z1); v(x1, 0, z1);
    v(x0, 0, z0); v(x0, depth, z0); v(x1, depth, z1);
  }
  return new Float32Array(out);
}
