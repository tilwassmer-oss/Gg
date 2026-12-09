/**
 * Support types and their mapping onto the voxel model.
 *  - fixed: all displacements zero (Dirichlet)
 *  - slide: displacement normal to the surface is zero, tangential motion free (bilateral)
 *  - pin:   bolt in a hole: radial and axial displacement zero, rotation about the hole axis free
 * slide and pin are imposed with stiff penalty springs u·n = 0 in arbitrary directions.
 */
import { surfaceNodeData } from './bc';
import { triangleNormal, type TriMesh, type Vec3 } from './mesh';
import type { VoxelGrid } from './voxelize';

export type SupportType = 'fixed' | 'slide' | 'pin';

export interface SupportInput {
  triangles: number[];
  type: SupportType;
  /** fixed only: which displacement components are locked (default all three) */
  axes?: [boolean, boolean, boolean];
}

/** Penalty stiffness factor relative to element stiffness (E·area/h). */
export const PENALTY_ALPHA = 50;

export interface GridSupport {
  type: SupportType;
  /** grid node -> attributed area */
  weights: Map<number, number>;
  /** grid node -> unit constraint directions */
  dirs: Map<number, Vec3[]>;
}

/** Eigen decomposition of a symmetric 3x3 matrix (Jacobi). Returns eigenvalues and column eigenvectors. */
export function eigSym3(A: number[][]): { values: number[]; vectors: Vec3[] } {
  const a = A.map((r) => [...r]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-300) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p], vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
  }
  return {
    values: [a[0][0], a[1][1], a[2][2]],
    vectors: [0, 1, 2].map((j) => [v[0][j], v[1][j], v[2][j]] as Vec3),
  };
}

function solve3(M: number[][], b: number[]): Vec3 | null {
  const [[a, b1, c], [d, e, f], [g, h, i]] = M;
  const det = a * (e * i - f * h) - b1 * (d * i - f * g) + c * (d * h - e * g);
  const scale = Math.abs(a) + Math.abs(e) + Math.abs(i);
  if (!(Math.abs(det) > 1e-9 * scale * scale * scale)) return null;
  const inv = [
    [e * i - f * h, c * h - b1 * i, b1 * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f],
    [d * h - e * g, b1 * g - a * h, a * e - b1 * d],
  ];
  return [0, 1, 2].map((r) => (inv[r][0] * b[0] + inv[r][1] * b[1] + inv[r][2] * b[2]) / det) as Vec3;
}

/**
 * Fit the axis of a (partial) cylindrical hole: direction = normal direction with the least spread,
 * centre = point closest (least squares) to all facet normal lines.
 */
export function fitPinAxis(m: TriMesh, tris: number[]): { axis: Vec3; center: Vec3 } {
  const N = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const n: Vec3 = [0, 0, 0];
  const p = m.positions, ix = m.indices;
  const items: { A: number; n: Vec3; x: Vec3 }[] = [];
  for (const t of tris) {
    const A = triangleNormal(m, t, n);
    if (A === 0) continue;
    const x: Vec3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) for (let d = 0; d < 3; d++) x[d] += p[ix[t * 3 + k] * 3 + d] / 3;
    items.push({ A, n: [n[0], n[1], n[2]], x });
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) N[r][c] += A * n[r] * n[c];
  }
  const { values, vectors } = eigSym3(N);
  let k = 0;
  for (let j = 1; j < 3; j++) if (values[j] < values[k]) k = j;
  const axis = vectors[k];
  // least squares centre: sum A (I - n n^T)(c - x) = 0, regularised along the axis
  let Atot = 0;
  const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const rhs = [0, 0, 0];
  const xm = [0, 0, 0];
  for (const it of items) {
    Atot += it.A;
    for (let r = 0; r < 3; r++) {
      xm[r] += it.A * it.x[r];
      for (let c = 0; c < 3; c++) {
        const P = (r === c ? 1 : 0) - it.n[r] * it.n[c];
        M[r][c] += it.A * P;
        rhs[r] += it.A * P * it.x[c];
      }
    }
  }
  for (let r = 0; r < 3; r++) xm[r] /= Atot || 1;
  // fix the position along the axis at the area centroid
  const eps = Atot;
  const ax = axis[0] * xm[0] + axis[1] * xm[1] + axis[2] * xm[2];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) M[r][c] += eps * axis[r] * axis[c];
    rhs[r] += eps * axis[r] * ax;
  }
  // a single flat facet (or a flat face) has no centre: fall back to its area centroid
  return { axis, center: solve3(M, rhs) ?? [xm[0], xm[1], xm[2]] };
}

/** Map a support onto grid nodes with its constraint directions. */
export function mapSupport(g: VoxelGrid, m: TriMesh, s: SupportInput): GridSupport {
  const { weights, normals } = surfaceNodeData(g, m, s.triangles);
  const dirs = new Map<number, Vec3[]>();
  if (s.type === 'fixed') return { type: s.type, weights, dirs };
  const gx = g.nx + 1, gy = g.ny + 1;
  const pin = s.type === 'pin' ? fitPinAxis(m, s.triangles) : null;
  for (const [gn, nn] of normals) {
    if (pin) {
      const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
      const r = [g.origin[0] + i * g.h - pin.center[0], g.origin[1] + j * g.h - pin.center[1], g.origin[2] + k * g.h - pin.center[2]];
      const ra = r[0] * pin.axis[0] + r[1] * pin.axis[1] + r[2] * pin.axis[2];
      const rad: Vec3 = [r[0] - ra * pin.axis[0], r[1] - ra * pin.axis[1], r[2] - ra * pin.axis[2]];
      const l = Math.hypot(...rad);
      const list: Vec3[] = [pin.axis];
      if (l > 1e-9) list.push([rad[0] / l, rad[1] / l, rad[2] / l]);
      dirs.set(gn, list);
    } else {
      const l = Math.hypot(...nn);
      if (l > 1e-12) dirs.set(gn, [[nn[0] / l, nn[1] / l, nn[2] / l]]);
    }
  }
  return { type: s.type, weights, dirs };
}

/**
 * Rank of the rigid-body modes restrained by the given constraints.
 * points: node positions; constraint directions per point. Returns rank 0..6.
 */
export function rigidRank(points: Vec3[], dirsPerPoint: Vec3[][]): number {
  if (points.length === 0) return 0;
  const c = [0, 0, 0];
  for (const p of points) for (let d = 0; d < 3; d++) c[d] += p[d] / points.length;
  let size = 0;
  for (const p of points) size = Math.max(size, Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]));
  size = size || 1;
  const G = new Float64Array(36);
  const row = new Float64Array(6);
  points.forEach((p, idx) => {
    const x = (p[0] - c[0]) / size, y = (p[1] - c[1]) / size, z = (p[2] - c[2]) / size;
    for (const n of dirsPerPoint[idx]) {
      // n · (t + θ × p) = n·t + θ·(p × n)
      row[0] = n[0]; row[1] = n[1]; row[2] = n[2];
      row[3] = y * n[2] - z * n[1];
      row[4] = z * n[0] - x * n[2];
      row[5] = x * n[1] - y * n[0];
      for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) G[a * 6 + b] += row[a] * row[b];
    }
  });
  // rank via eigen-free Cholesky with full pivoting
  let tr = 0;
  for (let i = 0; i < 6; i++) tr += G[i * 6 + i];
  if (tr === 0) return 0;
  const tol = 1e-7 * tr;
  const A = Float64Array.from(G);
  const used = new Uint8Array(6);
  let rank = 0;
  for (let step = 0; step < 6; step++) {
    let piv = -1, best = tol;
    for (let i = 0; i < 6; i++) if (!used[i] && A[i * 6 + i] > best) { best = A[i * 6 + i]; piv = i; }
    if (piv < 0) break;
    used[piv] = 1;
    rank++;
    const d = A[piv * 6 + piv];
    for (let i = 0; i < 6; i++) {
      if (used[i]) continue;
      const f = A[i * 6 + piv] / d;
      for (let j = 0; j < 6; j++) A[i * 6 + j] -= f * A[piv * 6 + j];
    }
  }
  return rank;
}
