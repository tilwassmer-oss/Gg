/**
 * Contact detection between the analysed part and surrounding bodies (holders, screws, weights):
 * triangles of the part that lie within `tol` of the other body's surface.
 */
import { pointTriangleDist2 } from './bc';
import { meshBBox, type TriMesh, type Vec3 } from './mesh';

export function contactTriangles(part: TriMesh, other: TriMesh, tol: number): number[] {
  const ob = meshBBox(other), pb = meshBBox(part);
  for (let d = 0; d < 3; d++) if (pb.min[d] > ob.max[d] + tol || pb.max[d] < ob.min[d] - tol) return [];
  const op = other.positions, oi = other.indices;
  const nO = oi.length / 3;
  // uniform grid over the other body, cell size ~ mean triangle size (at least 2·tol)
  let edge = 0;
  for (let t = 0; t < nO; t++) {
    const a = oi[t * 3] * 3, b = oi[t * 3 + 1] * 3;
    edge += Math.hypot(op[a] - op[b], op[a + 1] - op[b + 1], op[a + 2] - op[b + 2]);
  }
  const size = Math.max(...[0, 1, 2].map((d) => ob.max[d] - ob.min[d]));
  const cell = Math.max(2 * tol, edge / Math.max(1, nO), size / 200, 1e-6);
  const cells = new Map<string, number[]>();
  const ck = (i: number, j: number, k: number) => `${i},${j},${k}`;
  for (let t = 0; t < nO; t++) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let c = 0; c < 3; c++)
      for (let d = 0; d < 3; d++) {
        const v = op[oi[t * 3 + c] * 3 + d];
        lo[d] = Math.min(lo[d], v); hi[d] = Math.max(hi[d], v);
      }
    const i0 = Math.floor((lo[0] - tol) / cell), i1 = Math.floor((hi[0] + tol) / cell);
    const j0 = Math.floor((lo[1] - tol) / cell), j1 = Math.floor((hi[1] + tol) / cell);
    const k0 = Math.floor((lo[2] - tol) / cell), k1 = Math.floor((hi[2] + tol) / cell);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) * (k1 - k0 + 1) > 4096) continue; // degenerate sliver
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++)
        for (let k = k0; k <= k1; k++) {
          const key = ck(i, j, k);
          let l = cells.get(key);
          if (!l) cells.set(key, (l = []));
          l.push(t);
        }
  }
  const a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 0], c: Vec3 = [0, 0, 0];
  const near = (x: number, y: number, z: number) => {
    const l = cells.get(ck(Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell)));
    if (!l) return false;
    for (const t of l) {
      for (let d = 0; d < 3; d++) {
        a[d] = op[oi[t * 3] * 3 + d]; b[d] = op[oi[t * 3 + 1] * 3 + d]; c[d] = op[oi[t * 3 + 2] * 3 + d];
      }
      if (pointTriangleDist2(x, y, z, a, b, c) <= tol * tol) return true;
    }
    return false;
  };
  const pp = part.positions, pi = part.indices;
  const out: number[] = [];
  for (let t = 0; t < pi.length / 3; t++) {
    const v = [pi[t * 3] * 3, pi[t * 3 + 1] * 3, pi[t * 3 + 2] * 3];
    const cx = (pp[v[0]] + pp[v[1]] + pp[v[2]]) / 3, cy = (pp[v[0] + 1] + pp[v[1] + 1] + pp[v[2] + 1]) / 3, cz = (pp[v[0] + 2] + pp[v[1] + 2] + pp[v[2] + 2]) / 3;
    if (cx < ob.min[0] - tol || cx > ob.max[0] + tol || cy < ob.min[1] - tol || cy > ob.max[1] + tol || cz < ob.min[2] - tol || cz > ob.max[2] + tol) continue;
    if (near(cx, cy, cz)) out.push(t);
  }
  return out;
}
