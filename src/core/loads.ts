/**
 * Load types and their distribution onto the voxel nodes of the loaded surface.
 *
 * - force:   total force F in direction d, distributed proportional to the attributed area
 * - remote:  force F acting at a point P away from the surface, rigidly connected to it:
 *            same resultant as "force" plus the moment (P − c) × F
 * - bearing: a pin pushing in direction d on the wall of a hole; only the half of the wall facing
 *            the pin is loaded, with a cosine distribution
 * - torque:  moment T about an axis (hole axis or face normal) through the area centroid
 *
 * A moment M is distributed rigid-body like (as in an RBE3 element): f_i = w_i · θ × r_i with
 * θ = I⁻¹ M and I = Σ w_i (|r_i|² 1 − r_i r_iᵀ), so that Σ f_i = 0 and Σ r_i × f_i = M exactly.
 */
import { surfaceNodeData } from './bc';
import { G_N_PER_KG } from './materials';
import { triangleNormal, type TriMesh, type Vec3 } from './mesh';
import { eigSym3, fitPinAxis } from './supports';
import type { VoxelGrid } from './voxelize';

export type LoadKind = 'force' | 'remote' | 'bearing' | 'torque';

export interface LoadInput {
  triangles: number[];
  /** force magnitude in kg-force (kinds force, remote, bearing) */
  kg: number;
  /** direction (normalised internally); default gravity (0,0,-1) */
  dir?: Vec3;
  kind?: LoadKind;
  /** remote: point of application, mm */
  point?: Vec3;
  /** torque: moment in N·m (right-hand rule about `axis`) */
  torqueNm?: number;
  /** torque: axis; default hole axis (curved faces) or mean face normal (flat faces) */
  axis?: Vec3;
  /** load case index (default 0) */
  case?: number;
  /**
   * point / circular load: only the surface nodes of `triangles` within `radius` of `center` are
   * loaded; with radius 0 (point load) the node(s) nearest to the centre
   */
  center?: Vec3;
  radius?: number;
  /**
   * force on a face / circle: introduced through a counterpart (stamp) with this material, coupled to the face by an
   * elastic bedding (see stamp.ts); null/absent = uniform traction
   */
  via?: { E: number; nu: number; rigid?: boolean } | null;
}

/** Smallest contact radius of a point load, in voxels: a point load is spread over a small Hertz-like patch */
export const POINT_PATCH_VOXELS = 1.5;

export function isForceKind(k: LoadKind | undefined): boolean {
  return k !== 'torque';
}

/** Resultant force (N) and moment magnitude (N·mm) a load applies. */
export function loadMagnitude(ld: LoadInput): { forceN: number; torqueNmm: number } {
  if (ld.kind === 'torque') return { forceN: 0, torqueNmm: Math.abs(ld.torqueNm ?? 0) * 1000 };
  return { forceN: Math.max(0, ld.kg) * G_N_PER_KG, torqueNmm: 0 };
}

export function loadIsActive(ld: LoadInput): boolean {
  if (ld.triangles.length === 0) return false;
  return ld.kind === 'torque' ? Math.abs(ld.torqueNm ?? 0) > 0 : ld.kg > 0;
}

function normalize(d: Vec3): Vec3 {
  const l = Math.hypot(d[0], d[1], d[2]) || 1;
  return [d[0] / l, d[1] / l, d[2] / l];
}

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Axis for a torque load on the given triangles. */
export function torqueAxis(m: TriMesh, tris: number[]): Vec3 {
  const n: Vec3 = [0, 0, 0], sum: Vec3 = [0, 0, 0];
  let A = 0;
  for (const t of tris) {
    const a = triangleNormal(m, t, n);
    for (let d = 0; d < 3; d++) sum[d] += a * n[d];
    A += a;
  }
  const len = Math.hypot(...sum);
  // nearly flat face: twist about its normal; curved (hole / shaft): about the fitted axis
  if (A > 0 && len / A > 0.9) return [sum[0] / len, sum[1] / len, sum[2] / len];
  return fitPinAxis(m, tris).axis;
}

/**
 * Nodal forces of one load on the active grid nodes.
 * `active(gn)` tells whether a grid node is part of the model. Returns grid node -> force (N),
 * or null if the load does not touch the model.
 */
export function distributeLoad(
  g: VoxelGrid, m: TriMesh, ld: LoadInput, active: (gn: number) => boolean, gravity: Vec3 = [0, 0, -1],
): Map<number, Vec3> | null {
  const { weights, normals } = surfaceNodeData(g, m, ld.triangles);
  const gx = g.nx + 1, gy = g.ny + 1;
  const nodes: { gn: number; w: number; x: Vec3; n: Vec3 }[] = [];
  for (const [gn, w] of weights) {
    if (!active(gn) || !(w > 0)) continue;
    const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
    nodes.push({ gn, w, x: [g.origin[0] + i * g.h, g.origin[1] + j * g.h, g.origin[2] + k * g.h], n: normalize(normals.get(gn) ?? [0, 0, 1]) });
  }
  if (ld.center && nodes.length) {
    const [px, py, pz] = ld.center;
    const dist = nodes.map((nd) => Math.hypot(nd.x[0] - px, nd.x[1] - py, nd.x[2] - pz));
    const r = Math.max(0, ld.radius ?? 0);
    // review: never on single nodes. A point (or a circle smaller than the patch) spreads over a contact patch of
    // radius POINT_PATCH_VOXELS·h with the elliptic Hertz pressure p ∝ √(1 − (d/a)²); larger circles: uniform
    const a = Math.max(r, POINT_PATCH_VOXELS * g.h);
    const hertz = r < a;
    let keep = nodes.map((nd, i) => ({ nd, d: dist[i] })).filter((q) => q.d <= a);
    if (keep.length === 0) {
      const dmin = Math.min(...dist);
      keep = nodes.map((nd, i) => ({ nd, d: dist[i] })).filter((q) => q.d <= dmin + 0.25 * g.h);
    }
    nodes.length = 0;
    for (const { nd, d } of keep) nodes.push(hertz ? { ...nd, w: nd.w * Math.sqrt(Math.max(0.05, 1 - (d / a) ** 2)) } : nd);
  }
  if (nodes.length === 0) return null;
  const out = new Map<number, Vec3>();
  for (const nd of nodes) out.set(nd.gn, [0, 0, 0]);
  const kind = ld.kind ?? 'force';
  const dir = normalize(ld.dir ?? gravity);
  const F = Math.max(0, ld.kg) * G_N_PER_KG;

  if (kind === 'force' || kind === 'remote' || kind === 'bearing') {
    let wt = nodes.map((nd) => nd.w);
    if (kind === 'bearing') {
      // the pin presses on the part of the wall it moves towards; the wall normal points into the hole
      const cw = nodes.map((nd) => nd.w * Math.max(0, -(nd.n[0] * dir[0] + nd.n[1] * dir[1] + nd.n[2] * dir[2])));
      if (cw.some((v) => v > 0)) wt = cw;
    }
    const W = wt.reduce((a, b) => a + b, 0);
    nodes.forEach((nd, i) => {
      const f = out.get(nd.gn)!;
      for (let d = 0; d < 3; d++) f[d] += (F * wt[i] * dir[d]) / W;
    });
  }

  let M: Vec3 | null = null;
  const W = nodes.reduce((a, nd) => a + nd.w, 0);
  const c: Vec3 = [0, 0, 0];
  for (const nd of nodes) for (let d = 0; d < 3; d++) c[d] += (nd.w * nd.x[d]) / W;
  if (kind === 'remote' && ld.point) {
    const arm: Vec3 = [ld.point[0] - c[0], ld.point[1] - c[1], ld.point[2] - c[2]];
    M = cross(arm, [F * dir[0], F * dir[1], F * dir[2]]);
  } else if (kind === 'torque') {
    const axis = normalize(ld.axis ?? torqueAxis(m, ld.triangles));
    const T = (ld.torqueNm ?? 0) * 1000;
    M = [T * axis[0], T * axis[1], T * axis[2]];
  }
  if (M && (M[0] !== 0 || M[1] !== 0 || M[2] !== 0)) {
    const I = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const nd of nodes) {
      const r = [nd.x[0] - c[0], nd.x[1] - c[1], nd.x[2] - c[2]];
      const r2 = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) I[a][b] += nd.w * ((a === b ? r2 : 0) - r[a] * r[b]);
    }
    // pseudo-inverse (a load patch on a line cannot take a moment about that line)
    const { values, vectors } = eigSym3(I);
    const vmax = Math.max(...values.map(Math.abs));
    const theta: Vec3 = [0, 0, 0];
    for (let e = 0; e < 3; e++) {
      if (Math.abs(values[e]) <= 1e-9 * vmax) continue;
      const v = vectors[e];
      const p = (v[0] * M[0] + v[1] * M[1] + v[2] * M[2]) / values[e];
      for (let d = 0; d < 3; d++) theta[d] += p * v[d];
    }
    for (const nd of nodes) {
      const r: Vec3 = [nd.x[0] - c[0], nd.x[1] - c[1], nd.x[2] - c[2]];
      const t = cross(theta, r);
      const f = out.get(nd.gn)!;
      for (let d = 0; d < 3; d++) f[d] += nd.w * t[d];
    }
  }
  return out;
}
