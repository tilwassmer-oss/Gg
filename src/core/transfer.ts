/**
 * Carry a marked surface region (support, load) from one mesh over to another that follows the same surface
 * closely – e.g. from the original part to the surface of its optimised shape (generative design). A target
 * triangle belongs to the region when its centroid lies within `tol` of a region triangle and both face the same
 * way. Faces at supports and loads stay solid during the optimisation, so their surface is kept up to the
 * voxel staircase and the smoothing (well within one voxel).
 */
import type { TriMesh, Vec3 } from './mesh';

export function transferRegion(src: TriMesh, tris: readonly number[], dst: TriMesh, tol: number, minDot = 0.5): number[] {
  if (!tris.length || tol <= 0) return [];
  const sp = src.positions, si = src.indices;
  // region triangles: corners and unit normal
  const nT = tris.length;
  const tv = new Float64Array(nT * 9), tn = new Float64Array(nT * 3);
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  tris.forEach((t, k) => {
    for (let c = 0; c < 3; c++) {
      const v = si[t * 3 + c] * 3;
      for (let a = 0; a < 3; a++) {
        const x = sp[v + a];
        tv[k * 9 + c * 3 + a] = x;
        lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x);
      }
    }
    const n = normalOf(tv, k * 9);
    tn.set(n, k * 3);
  });
  lo = lo.map((x) => x - tol); hi = hi.map((x) => x + tol);
  // uniform hash of the region triangles (bounding boxes grown by tol)
  const cell = Math.max(2 * tol, 1e-9);
  const dims = [0, 1, 2].map((a) => Math.max(1, Math.min(256, Math.ceil((hi[a] - lo[a]) / cell))));
  const size = [0, 1, 2].map((a) => (hi[a] - lo[a]) / dims[a] || 1);
  const buckets = new Map<number, number[]>();
  const idx = (a: number, x: number) => Math.max(0, Math.min(dims[a] - 1, Math.floor((x - lo[a]) / size[a])));
  for (let k = 0; k < nT; k++) {
    const b0 = [0, 1, 2].map((a) => idx(a, Math.min(tv[k * 9 + a], tv[k * 9 + 3 + a], tv[k * 9 + 6 + a]) - tol));
    const b1 = [0, 1, 2].map((a) => idx(a, Math.max(tv[k * 9 + a], tv[k * 9 + 3 + a], tv[k * 9 + 6 + a]) + tol));
    for (let i = b0[0]; i <= b1[0]; i++)
      for (let j = b0[1]; j <= b1[1]; j++)
        for (let l = b0[2]; l <= b1[2]; l++) {
          const key = i + dims[0] * (j + dims[1] * l);
          const list = buckets.get(key);
          if (list) list.push(k); else buckets.set(key, [k]);
        }
  }
  const dp = dst.positions, di = dst.indices;
  const out: number[] = [];
  const corner = new Float64Array(9);
  const tol2 = tol * tol;
  for (let t = 0; t < di.length / 3; t++) {
    for (let c = 0; c < 3; c++) for (let a = 0; a < 3; a++) corner[c * 3 + a] = dp[di[t * 3 + c] * 3 + a];
    const p: Vec3 = [0, 1, 2].map((a) => (corner[a] + corner[3 + a] + corner[6 + a]) / 3) as Vec3;
    if (p[0] < lo[0] || p[1] < lo[1] || p[2] < lo[2] || p[0] > hi[0] || p[1] > hi[1] || p[2] > hi[2]) continue;
    const list = buckets.get(idx(0, p[0]) + dims[0] * (idx(1, p[1]) + dims[1] * idx(2, p[2])));
    if (!list) continue;
    const n = normalOf(corner, 0);
    for (const k of list) {
      if (n[0] * tn[k * 3] + n[1] * tn[k * 3 + 1] + n[2] * tn[k * 3 + 2] < minDot) continue;
      if (dist2PointTriangle(p, tv, k * 9) <= tol2) { out.push(t); break; }
    }
  }
  return out;
}

function normalOf(v: ArrayLike<number>, o: number): Vec3 {
  const ux = v[o + 3] - v[o], uy = v[o + 4] - v[o + 1], uz = v[o + 5] - v[o + 2];
  const wx = v[o + 6] - v[o], wy = v[o + 7] - v[o + 1], wz = v[o + 8] - v[o + 2];
  const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

/** squared distance from p to the triangle stored at v[o..o+8] (Ericson, Real-Time Collision Detection 5.1.5) */
function dist2PointTriangle(p: Vec3, v: ArrayLike<number>, o: number): number {
  const a = [v[o], v[o + 1], v[o + 2]], b = [v[o + 3], v[o + 4], v[o + 5]], c = [v[o + 6], v[o + 7], v[o + 8]];
  const sub = (x: number[], y: number[]) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
  const dot = (x: number[], y: number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const d2 = (q: number[]) => { const d = sub(p, q); return dot(d, d); };
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), e1 = dot(ac, ap);
  if (d1 <= 0 && e1 <= 0) return d2(a);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return d2(b);
  const vc = d1 * d4 - d3 * e1;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const s = d1 / (d1 - d3); return d2([a[0] + s * ab[0], a[1] + s * ab[1], a[2] + s * ab[2]]); }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return d2(c);
  const vb = d5 * e1 - d1 * d6;
  if (vb <= 0 && e1 >= 0 && d6 <= 0) { const s = e1 / (e1 - d6); return d2([a[0] + s * ac[0], a[1] + s * ac[1], a[2] + s * ac[2]]); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const s = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return d2([b[0] + s * (c[0] - b[0]), b[1] + s * (c[1] - b[1]), b[2] + s * (c[2] - b[2])]);
  }
  const den = 1 / (va + vb + vc), s = vb * den, w = vc * den;
  return d2([a[0] + ab[0] * s + ac[0] * w, a[1] + ab[1] * s + ac[1] * w, a[2] + ab[2] * s + ac[2] * w]);
}
