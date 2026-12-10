/**
 * Load introduction through a counterpart ("stamp"): the force is applied at a reference point of a rigid body that
 * is connected to the loaded face by an elastic bedding (the compliance of the counterpart, see beddingModulus). How
 * the force spreads over the face then follows from the stiffness of the part and of the counterpart – a soft
 * counterpart gives nearly uniform pressure, a stiff one concentrates it where the part is stiff, like a real contact
 * contact: the springs act mainly normal to the face (tangential stiffness TANGENTIAL × normal, a little friction, so a
 * stiff counterpart does not glue a "reinforcement" onto the face) and, if the counterpart presses, only in
 * compression – nodes that would be pulled lift off (active-set iterations). A pulling counterpart stays attached. The resulting nodal forces replace the uniform distribution; everything
 * downstream (load cases, what-if, non-linear, buckling) uses them like any other load.
 *
 * With A = K + S (S = bedding springs to ground) and B the rigid-body map of the stamp (u_i = t + θ × (x_i − x_ref)):
 *   A u = S B q,   Bᵀ S (B q − u) = [F; 0]  ⇒  (BᵀSB − BᵀS Z) q = [F; 0],  Z = A⁻¹ S B  (6 solves, one block CG)
 * and the contact forces are f_i = S_i (B_i q − u_i).
 */
import { buildHierarchy, setPenalty, solveBlockPCG, type Level } from './fem';
import type { Vec3 } from './mesh';

export interface StampInput {
  /** loaded node ids, their attributed areas (mm²) and positions */
  nodes: number[];
  area: number[];
  x: Vec3[];
  /** spring stiffness per area (N/mm³) per node (already capped) */
  k: number[];
  /** outward surface normal per node */
  n: Vec3[];
  /** total force (N) at the reference point */
  F: Vec3;
  ref: Vec3;
}

/** tangential / normal stiffness of the contact springs */
export const TANGENTIAL = 0.05;
const MAX_ACTIVE_SET = 6;

/** Copy of the fine level with extra grounded springs (its own penalty, diagonal and prolongation). */
function withSprings(L0: Level, extra: Map<number, Float64Array>): Level {
  const blocks = new Map<number, Float64Array>();
  for (let i = 0; i < L0.penNode.length; i++) blocks.set(L0.penNode[i], L0.penS.slice(i * 6, i * 6 + 6));
  for (const [n, b] of extra) {
    const cur = blocks.get(n);
    if (cur) for (let q = 0; q < 6; q++) cur[q] += b[q];
    else blocks.set(n, Float64Array.from(b));
  }
  const L: Level = { ...L0, diag: new Float64Array(L0.diag.length), pPtr: undefined, pIdx: undefined, pW: undefined, chol: undefined, par: undefined };
  setPenalty(L, blocks);
  return L;
}

/** Contact forces per node (same order as inp.nodes), or null if the system is singular. */
export function stampForces(L0: Level, Ke1: Float64Array, E: number, inp: StampInput, tol = 1e-8): Vec3[] | null {
  const m = inp.nodes.length;
  // spring block per node: k A (n nᵀ + τ (I − n nᵀ)), symmetric 3×3 as (xx, yy, zz, xy, yz, zx)
  const block = (i: number): Float64Array => {
    const k = inp.k[i] * inp.area[i], [nx, ny, nz] = inp.n[i], t = TANGENTIAL;
    const a = (p: number, q: number, same: boolean) => k * (t * (same ? 1 : 0) + (1 - t) * p * q);
    return Float64Array.from([a(nx, nx, true), a(ny, ny, true), a(nz, nz, true), a(nx, ny, false), a(ny, nz, false), a(nz, nx, false)]);
  };
  const mul = (b: Float64Array, v: Vec3): Vec3 => [
    b[0] * v[0] + b[3] * v[1] + b[5] * v[2], b[3] * v[0] + b[1] * v[1] + b[4] * v[2], b[5] * v[0] + b[4] * v[1] + b[2] * v[2],
  ];
  const blocks = inp.nodes.map((_, i) => block(i));
  const active = new Uint8Array(m).fill(1);
  const nDof = L0.nNodes * 3;
  const r = inp.x.map((x) => [x[0] - inp.ref[0], x[1] - inp.ref[1], x[2] - inp.ref[2]] as Vec3);
  // B columns: translations x, y, z; rotations about x, y, z (θ × r)
  const Bi = (i: number, j: number): Vec3 => {
    if (j < 3) return [j === 0 ? 1 : 0, j === 1 ? 1 : 0, j === 2 ? 1 : 0];
    const [rx, ry, rz] = r[i];
    return j === 3 ? [0, -rz, ry] : j === 4 ? [rz, 0, -rx] : [-ry, rx, 0];
  };
  // only a counterpart that presses can lift off; one that pulls must be attached (glued, hooked) and stays bonded
  let fn = 0;
  for (let i = 0; i < m; i++) for (let d = 0; d < 3; d++) fn += inp.F[d] * inp.area[i] * inp.n[i][d];
  const unilateral = fn < 0;
  let out: Vec3[] | null = null;
  for (let pass = 0; pass < MAX_ACTIVE_SET; pass++) {
    const extra = new Map<number, Float64Array>();
    for (let i = 0; i < m; i++) if (active[i]) extra.set(inp.nodes[i], blocks[i]);
    const levels = buildHierarchy(withSprings(L0, extra), Ke1, E);
    const rhs = Array.from({ length: 6 }, (_, j) => {
      const f = new Float64Array(nDof);
      for (let i = 0; i < m; i++) {
        if (!active[i]) continue;
        const sb = mul(blocks[i], Bi(i, j)), n3 = inp.nodes[i] * 3;
        for (let d = 0; d < 3; d++) if (!L0.fixed[n3 + d]) f[n3 + d] = sb[d];
      }
      return f;
    });
    const Z = solveBlockPCG(levels, rhs, { tol }).map((s) => s.u);
    const zi = (j: number, i: number): Vec3 => { const n3 = inp.nodes[i] * 3; return [Z[j][n3], Z[j][n3 + 1], Z[j][n3 + 2]]; };
    // M = BᵀSB − BᵀS Z
    const M = new Float64Array(36);
    for (let a = 0; a < 6; a++)
      for (let b = 0; b < 6; b++) {
        let s = 0;
        for (let i = 0; i < m; i++) {
          if (!active[i]) continue;
          const sb = mul(blocks[i], Bi(i, a)), bb = Bi(i, b), z = zi(b, i);
          for (let d = 0; d < 3; d++) s += sb[d] * (bb[d] - z[d]);
        }
        M[a * 6 + b] = s;
      }
    for (let a = 0; a < 6; a++) for (let b = a + 1; b < 6; b++) M[a * 6 + b] = M[b * 6 + a] = (M[a * 6 + b] + M[b * 6 + a]) / 2;
    const q = pinvSolve(M, [inp.F[0], inp.F[1], inp.F[2], 0, 0, 0]);
    if (!q) return out;
    out = [];
    let changed = false, nActive = 0;
    for (let i = 0; i < m; i++) {
      if (!active[i]) { out.push([0, 0, 0]); continue; }
      const gap: Vec3 = [0, 0, 0];
      for (let j = 0; j < 6; j++) {
        const b = Bi(i, j), z = zi(j, i);
        for (let d = 0; d < 3; d++) gap[d] += (b[d] - z[d]) * q[j];
      }
      const f = mul(blocks[i], gap);
      out.push(f);
      // the counterpart can only push: force along the outward normal = pulling ⇒ the node lifts off
      if (unilateral && f[0] * inp.n[i][0] + f[1] * inp.n[i][1] + f[2] * inp.n[i][2] > 1e-9 * Math.hypot(...inp.F) && pass < MAX_ACTIVE_SET - 1) {
        active[i] = 0; changed = true;
      } else nActive++;
    }
    if (!changed || nActive === 0) break;
  }
  if (!out) return null;
  // exact total force (round-off of the solves, last lift-offs)
  const sum: Vec3 = [0, 0, 0];
  for (const f of out) for (let d = 0; d < 3; d++) sum[d] += f[d];
  let W = 0;
  for (let i = 0; i < m; i++) if (active[i]) W += inp.area[i];
  for (let i = 0; i < m; i++) if (active[i]) for (let d = 0; d < 3; d++) out[i][d] += ((inp.F[d] - sum[d]) * inp.area[i]) / W;
  return out;
}

/** Solve the symmetric 6×6 system with a pseudo-inverse (modes the face cannot take, e.g. rotation of a line). */
function pinvSolve(M: Float64Array, b: number[]): number[] | null {
  const n = 6;
  const A = Float64Array.from(M);
  const V = new Float64Array(36);
  for (let i = 0; i < n; i++) V[i * 6 + i] = 1;
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let qq = p + 1; qq < n; qq++) off += A[p * 6 + qq] ** 2;
    if (off < 1e-24 * (A[0] ** 2 + A[7] ** 2 + A[14] ** 2 + 1e-300)) break;
    for (let p = 0; p < n; p++)
      for (let qq = p + 1; qq < n; qq++) {
        const apq = A[p * 6 + qq];
        if (Math.abs(apq) < 1e-300) continue;
        const th = (A[qq * 6 + qq] - A[p * 6 + p]) / (2 * apq);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = A[k * 6 + p], akq = A[k * 6 + qq];
          A[k * 6 + p] = c * akp - s * akq; A[k * 6 + qq] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = A[p * 6 + k], aqk = A[qq * 6 + k];
          A[p * 6 + k] = c * apk - s * aqk; A[qq * 6 + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = V[k * 6 + p], vkq = V[k * 6 + qq];
          V[k * 6 + p] = c * vkp - s * vkq; V[k * 6 + qq] = s * vkp + c * vkq;
        }
      }
  }
  let vmax = 0;
  for (let i = 0; i < n; i++) vmax = Math.max(vmax, Math.abs(A[i * 6 + i]));
  if (!(vmax > 0)) return null;
  const x = [0, 0, 0, 0, 0, 0];
  for (let e = 0; e < n; e++) {
    const lam = A[e * 6 + e];
    if (Math.abs(lam) <= 1e-10 * vmax) continue;
    let p = 0;
    for (let k = 0; k < n; k++) p += V[k * 6 + e] * b[k];
    p /= lam;
    for (let k = 0; k < n; k++) x[k] += p * V[k * 6 + e];
  }
  return x;
}
