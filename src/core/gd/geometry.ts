/**
 * Geometry output of the generative design (v2, phase 4).
 *
 * 1. Iso surface ρ̄ = 0.5 of the densities, sampled 2× finer by trilinear interpolation between the cell centres,
 *    triangulated by marching tetrahedra (six tetrahedra per cube along its main diagonal, Kuhn). Unlike the
 *    256-case marching-cubes table this has no ambiguous cases: the piecewise linear level set is a closed
 *    2-manifold, which the Boolean below needs.
 * 2. Taubin smoothing (λ = 0.5, μ = −0.53, 10 passes; Taubin 1995) – vertices in or next to keep zones stay put.
 * 3. Boolean with manifold-3d (loaded by the caller, see worker/manifold.ts), the iso part simplified within h/4 first:
 *      result = ((Iso − Keep) ∪ (Original ∩ Keep)) − Keep-free
 *    so holes and contact faces in keep zones are the original's, exactly, and the result is manifold.
 */
import type { AvoidShape } from './setup';
import { rotMatrix } from './setup';
import type { ManifoldToplevel, Manifold as ManifoldT } from 'manifold-3d';

export interface Surface { positions: Float32Array; indices: Uint32Array }
export interface Grid { nx: number; ny: number; nz: number; h: number; origin: readonly [number, number, number] | number[] }

// the six tetrahedra of a cube (corner bits x = 1, y = 2, z = 4), all along the diagonal 0 → 7
const TETS: number[][] = [[0, 1, 3, 7], [0, 1, 5, 7], [0, 2, 3, 7], [0, 2, 6, 7], [0, 4, 5, 7], [0, 4, 6, 7]];

/**
 * Iso surface of cell densities (one value per element, `elCell` its cell) at `iso`, sampled `up`× finer.
 * Cells without an element count as 0; the sample lattice is padded with 0 so the surface is closed.
 */
export function isoSurface(grid: Grid, elCell: Int32Array, rho: ArrayLike<number>, iso: number | 'volume' = 0.5, up = 2): Surface {
  const { nx, ny, nz, h } = grid;
  const o = grid.origin;
  const D = new Float32Array(nx * ny * nz);
  for (let e = 0; e < elCell.length; e++) D[elCell[e]] = rho[e];
  const at = (i: number, j: number, k: number) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? 0 : D[i + nx * (j + ny * k)]);
  // fine samples s = 0 … up·n − 1 at cell-centre coordinate (s + 0.5)/up − 0.5, plus one padding sample each side
  const mx = up * nx + 2, my = up * ny + 2, mz = up * nz + 2;
  const F = new Float32Array(mx * my * mz);
  const w1 = (s: number) => { const u = (s + 0.5) / up - 0.5, i = Math.floor(u); return [i, u - i] as const; };
  const ix = Array.from({ length: up * nx }, (_, s) => w1(s)), iy = Array.from({ length: up * ny }, (_, s) => w1(s)), iz = Array.from({ length: up * nz }, (_, s) => w1(s));
  for (let c = 0; c < up * nz; c++) {
    const [k, tz] = iz[c];
    for (let b = 0; b < up * ny; b++) {
      const [j, ty] = iy[b];
      for (let a = 0; a < up * nx; a++) {
        const [i, tx] = ix[a];
        // skip far from any material (all eight neighbours empty)
        const v000 = at(i, j, k), v100 = at(i + 1, j, k), v010 = at(i, j + 1, k), v110 = at(i + 1, j + 1, k);
        const v001 = at(i, j, k + 1), v101 = at(i + 1, j, k + 1), v011 = at(i, j + 1, k + 1), v111 = at(i + 1, j + 1, k + 1);
        const x00 = v000 + tx * (v100 - v000), x10 = v010 + tx * (v110 - v010), x01 = v001 + tx * (v101 - v001), x11 = v011 + tx * (v111 - v011);
        const y0 = x00 + ty * (x10 - x00), y1 = x01 + ty * (x11 - x01);
        F[(a + 1) + mx * ((b + 1) + my * (c + 1))] = y0 + tz * (y1 - y0);
      }
    }
  }
  const step = h / up;
  // sample (a, b, c) of the padded lattice sits at origin + (a − 1 + 0.5)·step
  const px = (a: number) => o[0] + (a - 0.5) * step, py = (b: number) => o[1] + (b - 0.5) * step, pz = (c: number) => o[2] + (c - 0.5) * step;
  const off = [0, 1, mx, mx + 1, mx * my, mx * my + 1, mx * my + mx, mx * my + mx + 1];
  const march = (level: number): Surface => {
  const pos: number[] = [], idx: number[] = [];
  const vmap = new Map<number, number>();
  const val = (s: number) => { const v = F[s] - level; return v === 0 ? 1e-7 : v; };
  /** vertex on the edge between samples p (lower) and q = p + offset(d) */
  const vert = (p: number, d: number, q: number) => {
    const key = p * 8 + d;
    let v = vmap.get(key);
    if (v !== undefined) return v;
    const fp = val(p), fq = val(q), t = fp / (fp - fq);
    const ap = p % mx, bp = Math.floor(p / mx) % my, cp = Math.floor(p / (mx * my));
    const aq = q % mx, bq = Math.floor(q / mx) % my, cq = Math.floor(q / (mx * my));
    v = pos.length / 3;
    pos.push(px(ap) + t * (px(aq) - px(ap)), py(bp) + t * (py(bq) - py(bp)), pz(cp) + t * (pz(cq) - pz(cp)));
    vmap.set(key, v);
    return v;
  };
  const corner = new Int32Array(4), fv = new Float64Array(4);
  const tri = (a: number, b: number, c: number, inside: number[], outside: number[], vs: number[]) => {
    // orient: normal from inside to outside
    const P = (v: number) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
    const A = P(a), B = P(b), C = P(c);
    const n = [(B[1] - A[1]) * (C[2] - A[2]) - (B[2] - A[2]) * (C[1] - A[1]), (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]), (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0])];
    const ci = [0, 0, 0], co = [0, 0, 0];
    for (const s of inside) for (let d = 0; d < 3; d++) ci[d] += vs[s * 3 + d] / inside.length;
    for (const s of outside) for (let d = 0; d < 3; d++) co[d] += vs[s * 3 + d] / outside.length;
    const dot = n[0] * (co[0] - ci[0]) + n[1] * (co[1] - ci[1]) + n[2] * (co[2] - ci[2]);
    if (dot >= 0) idx.push(a, b, c); else idx.push(a, c, b);
  };
  const cpos = new Float64Array(12);
  for (let c = 0; c < mz - 1; c++) for (let b = 0; b < my - 1; b++) for (let a = 0; a < mx - 1; a++) {
    const base = a + mx * (b + my * c);
    // quick reject: all eight corners on one side
    let nin = 0;
    for (let q = 0; q < 8; q++) if (F[base + off[q]] >= level) nin++;
    if (nin === 0 || nin === 8) continue;
    for (const T of TETS) {
      let m = 0;
      for (let q = 0; q < 4; q++) { corner[q] = T[q]; fv[q] = val(base + off[T[q]]); if (fv[q] > 0) m |= 1 << q; }
      if (m === 0 || m === 15) continue;
      const ins: number[] = [], outs: number[] = [];
      for (let q = 0; q < 4; q++) {
        (m & (1 << q) ? ins : outs).push(q);
        const cb = T[q];
        cpos[q * 3] = px(a + (cb & 1)); cpos[q * 3 + 1] = py(b + ((cb >> 1) & 1)); cpos[q * 3 + 2] = pz(c + (cb >> 2));
      }
      // edge between tet corners q < r: lower sample is the one with the smaller corner bits (all edges are monotone)
      const ev = (q: number, r: number) => {
        let lo = T[q], hi = T[r];
        if (lo > hi) { const t = lo; lo = hi; hi = t; }
        return vert(base + off[lo], hi - lo, base + off[hi]);
      };
      const vs = Array.from(cpos);
      if (ins.length === 1 || ins.length === 3) {
        const [s, rest] = ins.length === 1 ? [ins[0], outs] : [outs[0], ins];
        tri(ev(s, rest[0]), ev(s, rest[1]), ev(s, rest[2]), ins, outs, vs);
      } else {
        const [i0, i1] = ins, [o0, o1] = outs;
        const a0 = ev(i0, o0), a1 = ev(i0, o1), b0 = ev(i1, o0), b1 = ev(i1, o1);
        tri(a0, a1, b1, ins, outs, vs);
        tri(a0, b1, b0, ins, outs, vs);
      }
    }
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
  };
  if (iso !== 'volume') return march(iso);
  // volume-preserving level: the surface encloses as much as the solid cells (ρ̄ ≥ 0.5). A level of 0.5 on the
  // interpolated field loses thin and diagonal members (the interpolation lowers the values next to them)
  let solid = 0;
  for (let e = 0; e < elCell.length; e++) if (rho[e] >= 0.5) solid++;
  const want = solid * h * h * h;
  let lo = 0.2, hi = 0.5, best = march(0.5);
  if (want <= 0 || surfaceVolume(best) >= want) return best;
  for (let it = 0; it < 8; it++) {
    const mid = 0.5 * (lo + hi);
    const s = march(mid), v = surfaceVolume(s);
    best = s;
    if (Math.abs(v / want - 1) < 0.01) break;
    if (v < want) hi = mid; else lo = mid;
  }
  return best;
}

/** enclosed volume of a closed, outward oriented surface (divergence theorem) */
export function surfaceVolume(s: Surface): number {
  const p = s.positions, ix = s.indices;
  let v = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/**
 * Taubin smoothing (λ|μ steps, smooths without shrinking). `fixed(v)` true keeps a vertex where it is.
 * Neighbours from the triangle edges, stored compactly (CSR).
 */
export function taubin(s: Surface, passes = 10, lambda = 0.5, mu = -0.53, fixed?: (x: number, y: number, z: number) => boolean): Surface {
  const p = Float32Array.from(s.positions), ix = s.indices, nv = p.length / 3;
  const deg = new Int32Array(nv + 1);
  for (let t = 0; t < ix.length; t += 3) for (let a = 0; a < 3; a++) { deg[ix[t + a]] += 2; }
  const start = new Int32Array(nv + 1);
  for (let v = 0; v < nv; v++) start[v + 1] = start[v] + deg[v];
  const nb = new Int32Array(start[nv]), fill = start.slice(0, nv);
  for (let t = 0; t < ix.length; t += 3)
    for (let a = 0; a < 3; a++) { const v = ix[t + a]; nb[fill[v]++] = ix[t + (a + 1) % 3]; nb[fill[v]++] = ix[t + (a + 2) % 3]; }
  // each neighbour appears twice (two triangles per edge): the mean is unchanged
  const pin = new Uint8Array(nv);
  if (fixed) for (let v = 0; v < nv; v++) pin[v] = fixed(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]) ? 1 : 0;
  const tmp = new Float32Array(p.length);
  const pass = (f: number) => {
    for (let v = 0; v < nv; v++) {
      const a = start[v], b = start[v + 1];
      if (pin[v] || b === a) { tmp[v * 3] = p[v * 3]; tmp[v * 3 + 1] = p[v * 3 + 1]; tmp[v * 3 + 2] = p[v * 3 + 2]; continue; }
      let sx = 0, sy = 0, sz = 0;
      for (let q = a; q < b; q++) { const u = nb[q] * 3; sx += p[u]; sy += p[u + 1]; sz += p[u + 2]; }
      const m = b - a;
      tmp[v * 3] = p[v * 3] + f * (sx / m - p[v * 3]);
      tmp[v * 3 + 1] = p[v * 3 + 1] + f * (sy / m - p[v * 3 + 1]);
      tmp[v * 3 + 2] = p[v * 3 + 2] + f * (sz / m - p[v * 3 + 2]);
    }
    p.set(tmp);
  };
  for (let k = 0; k < passes; k++) { pass(lambda); pass(mu); }
  return { positions: p, indices: s.indices };
}

/** a Manifold from a triangle soup or indexed surface: coincident vertices merged; null if it is not a closed solid */
export function toManifold(M: ManifoldToplevel, s: { positions: ArrayLike<number>; indices: ArrayLike<number> }): ManifoldT | null {
  try {
    const mesh = new M.Mesh({ numProp: 3, vertProperties: Float32Array.from(s.positions), triVerts: Uint32Array.from(s.indices) });
    const m = new M.Manifold(mesh.merge());
    return m.status() === 'NoError' ? m : null;
  } catch {
    return null;
  }
}

function shapeManifold(M: ManifoldToplevel, sh: AvoidShape): ManifoldT {
  const R = rotMatrix(sh.rot);
  const base = sh.kind === 'box'
    ? M.Manifold.cube(sh.size as [number, number, number], true)
    // cylinder along local y (as three.js), manifold builds it along z
    : M.Manifold.cylinder(sh.height, sh.radius, sh.radius, 48, true).rotate([-90, 0, 0]);
  const c = sh.center;
  return base.transform([R[0], R[3], R[6], 0, R[1], R[4], R[7], 0, R[2], R[5], R[8], 0, c[0], c[1], c[2], 1]);
}

export type ExactStatus = 'exact' | 'noOriginal' | 'failed';

/**
 * The final design mesh: ((Iso − Keep) ∪ (Original ∩ Keep)) − Keep-free; only the iso part is simplified (h/4).
 * Falls back to the iso surface (status ≠ 'exact') when the original is not a closed solid or a Boolean fails.
 */
export function exactDesign(M: ManifoldToplevel, iso: Surface, original: { positions: ArrayLike<number>; indices: ArrayLike<number> } | null,
  keep: Surface | null, avoid: { shapes: AvoidShape[]; bodies: { positions: ArrayLike<number>; indices: ArrayLike<number> }[] }, h: number):
  { surface: Surface; status: ExactStatus } {
  const isoM = toManifold(M, iso);
  if (!isoM) return { surface: iso, status: 'failed' };
  const gc: ManifoldT[] = [isoM];
  try {
    // the iso part is thinned out within h/4 before the Booleans, so the original's geometry (holes!) and the cuts
    // stay exact
    let res = isoM.simplify(h / 4);
    gc.push(res);
    let status: ExactStatus = 'exact';
    if (keep && keep.indices.length) {
      const keepM = toManifold(M, keep);
      const orig = original ? toManifold(M, original) : null;
      if (keepM) gc.push(keepM);
      if (orig) gc.push(orig);
      if (keepM && orig) {
        const inKeep = orig.intersect(keepM);
        const outside = res.subtract(keepM);
        gc.push(inKeep, outside);
        res = outside.add(inKeep);
        gc.push(res);
      } else if (!orig) status = 'noOriginal';
    }
    const cut: ManifoldT[] = avoid.shapes.map((s) => shapeManifold(M, s));
    for (const b of avoid.bodies) { const m = toManifold(M, b); if (m) cut.push(m); }
    gc.push(...cut);
    if (cut.length) { res = res.subtract(M.Manifold.union(cut)); gc.push(res); }
    const mesh = res.getMesh();
    if (!mesh.triVerts.length) return { surface: iso, status: 'failed' };
    const np = mesh.numProp, nv = mesh.vertProperties.length / np;
    const positions = new Float32Array(nv * 3);
    for (let v = 0; v < nv; v++) for (let d = 0; d < 3; d++) positions[v * 3 + d] = mesh.vertProperties[v * np + d];
    return { surface: { positions, indices: Uint32Array.from(mesh.triVerts) }, status };
  } catch {
    return { surface: iso, status: 'failed' };
  } finally {
    for (const m of gc) try { m.delete(); } catch { /* already freed */ }
  }
}
