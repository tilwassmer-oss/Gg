import { triangleNormal, type TriMesh, type Vec3 } from './mesh';
import type { VoxelGrid } from './voxelize';

/** Grid node index for node (i,j,k), 0 <= i <= nx. */
export function gridNodeIndex(g: VoxelGrid, i: number, j: number, k: number): number {
  return i + (g.nx + 1) * (j + (g.ny + 1) * k);
}

const DIRS: readonly [number, number, number][] = [
  [-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1],
];

/** Squared distance from point p to triangle abc (Ericson, Real-Time Collision Detection). */
export function pointTriangleDist2(
  px: number, py: number, pz: number,
  a: Vec3, b: Vec3, c: Vec3,
): number {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
  const apx = px - a[0], apy = py - a[1], apz = pz - a[2];
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  let qx: number, qy: number, qz: number;
  const set = (x: number, y: number, z: number) => { qx = x; qy = y; qz = z; };
  if (d1 <= 0 && d2 <= 0) set(a[0], a[1], a[2]);
  else {
    const bpx = px - b[0], bpy = py - b[1], bpz = pz - b[2];
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = px - c[0], cpy = py - c[1], cpz = pz - c[2];
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) set(b[0], b[1], b[2]);
    else if (d6 >= 0 && d5 <= d6) set(c[0], c[1], c[2]);
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3);
      set(a[0] + v * abx, a[1] + v * aby, a[2] + v * abz);
    } else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const v = d2 / (d2 - d6);
      set(a[0] + v * acx, a[1] + v * acy, a[2] + v * acz);
    } else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const v = (d4 - d3) / (d4 - d3 + (d5 - d6));
      set(b[0] + v * (c[0] - b[0]), b[1] + v * (c[1] - b[1]), b[2] + v * (c[2] - b[2]));
    } else {
      const den = 1 / (va + vb + vc);
      const v = vb * den, w = vc * den;
      set(a[0] + abx * v + acx * w, a[1] + aby * v + acy * w, a[2] + abz * v + acz * w);
    }
  }
  return (px - qx!) ** 2 + (py - qy!) ** 2 + (pz - qz!) ** 2;
}

/**
 * Map a set of mesh triangles to the exposed voxel faces that represent them.
 * Returns, per grid node, the attributed surface area (mm²).
 */
export function surfaceNodeWeights(g: VoxelGrid, m: TriMesh, tris: Iterable<number>): Map<number, number> {
  return surfaceNodeData(g, m, tris).weights;
}

export interface SurfaceNodeData {
  /** attributed surface area per grid node (mm²) */
  weights: Map<number, number>;
  /** area-weighted sum of the generating triangles' unit normals per grid node (not normalised) */
  normals: Map<number, Vec3>;
}

/** Like surfaceNodeWeights, additionally with the surface normals of the selected triangles. */
export function surfaceNodeData(g: VoxelGrid, m: TriMesh, tris: Iterable<number>): SurfaceNodeData {
  const { nx, ny, nz, h, origin } = g;
  const occ = g.bcOcc ?? g.occ;
  const dmax = 0.87 * h;
  const dmax2 = dmax * dmax;
  const faces = new Map<number, Vec3>();
  const n: Vec3 = [0, 0, 0];
  const a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 0], c: Vec3 = [0, 0, 0];
  const p = m.positions, ix = m.indices;
  const solid = (i: number, j: number, k: number) =>
    i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && occ[i + nx * (j + ny * k)] === 1;

  for (const t of tris) {
    if (triangleNormal(m, t, n) === 0) continue;
    for (let d = 0; d < 3; d++) {
      a[d] = p[ix[t * 3] * 3 + d];
      b[d] = p[ix[t * 3 + 1] * 3 + d];
      c[d] = p[ix[t * 3 + 2] * 3 + d];
    }
    const lo = [0, 0, 0], hi = [0, 0, 0];
    const dims = [nx, ny, nz];
    for (let d = 0; d < 3; d++) {
      const mn = Math.min(a[d], b[d], c[d]) - dmax - h;
      const mx = Math.max(a[d], b[d], c[d]) + dmax + h;
      lo[d] = Math.max(0, Math.floor((mn - origin[d]) / h));
      hi[d] = Math.min(dims[d] - 1, Math.floor((mx - origin[d]) / h));
    }
    for (let k = lo[2]; k <= hi[2]; k++)
      for (let j = lo[1]; j <= hi[1]; j++)
        for (let i = lo[0]; i <= hi[0]; i++) {
          if (!solid(i, j, k)) continue;
          for (let f = 0; f < 6; f++) {
            const [dx, dy, dz] = DIRS[f];
            if (solid(i + dx, j + dy, k + dz)) continue;
            if (dx * n[0] + dy * n[1] + dz * n[2] < 0.25) continue;
            const key = (i + nx * (j + ny * k)) * 6 + f;
            if (faces.has(key)) continue;
            const fx = origin[0] + (i + 0.5 + 0.5 * dx) * h;
            const fy = origin[1] + (j + 0.5 + 0.5 * dy) * h;
            const fz = origin[2] + (k + 0.5 + 0.5 * dz) * h;
            if (pointTriangleDist2(fx, fy, fz, a, b, c) <= dmax2) faces.set(key, [n[0], n[1], n[2]]);
          }
        }
  }

  const weights = new Map<number, number>();
  const normals = new Map<number, Vec3>();
  const q = (h * h) / 4;
  for (const [key, fn] of faces) {
    const f = key % 6;
    const cell = (key - f) / 6;
    const i = cell % nx, j = ((cell - i) / nx) % ny, k = Math.floor(cell / (nx * ny));
    const axis = f >> 1;
    const side = f & 1;
    // partly filled boundary cells carry less: their faces get a share by stiffness weight, so that a traction
    // on a surface strains the voxel body evenly
    const cw = g.weight ? Math.min(1, g.weight[cell]) : 1;
    const base = [i, j, k];
    base[axis] += side;
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    for (let du = 0; du < 2; du++)
      for (let dv = 0; dv < 2; dv++) {
        const nn = [base[0], base[1], base[2]];
        nn[u] += du;
        nn[v] += dv;
        const gi = gridNodeIndex(g, nn[0], nn[1], nn[2]);
        weights.set(gi, (weights.get(gi) ?? 0) + q * cw);
        let nn3 = normals.get(gi);
        if (!nn3) normals.set(gi, (nn3 = [0, 0, 0]));
        nn3[0] += q * cw * fn[0]; nn3[1] += q * cw * fn[1]; nn3[2] += q * cw * fn[2];
      }
  }
  return { weights, normals };
}

/**
 * Mesh triangles that no voxel face represents: no exposed face of a solid voxel with a matching normal lies within
 * 0.87 h of the triangle (same criterion as surfaceNodeData). Typically features thinner or smaller than about half
 * a voxel. Returns the triangles and their area share of the whole surface.
 */
export function unmappedTriangles(g: VoxelGrid, m: TriMesh): { triangles: number[]; share: number } {
  const { nx, ny, nz, h, origin, occ } = g;
  const dmax2 = (0.87 * h) ** 2;
  const n: Vec3 = [0, 0, 0];
  const a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 0], c: Vec3 = [0, 0, 0];
  const p = m.positions, ix = m.indices;
  const solid = (i: number, j: number, k: number) =>
    i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && occ[i + nx * (j + ny * k)] === 1;
  const dims = [nx, ny, nz];
  const out: number[] = [];
  let total = 0, missing = 0;
  const nT = ix.length / 3;
  for (let t = 0; t < nT; t++) {
    const A = triangleNormal(m, t, n);
    if (!(A > 0)) continue;
    for (let d = 0; d < 3; d++) {
      a[d] = p[ix[t * 3] * 3 + d];
      b[d] = p[ix[t * 3 + 1] * 3 + d];
      c[d] = p[ix[t * 3 + 2] * 3 + d];
    }
    // inner faces (two touching bodies of an assembly): solid on both sides, nothing to represent
    const cell = (s: number) => [0, 1, 2].map((d) => Math.floor(((a[d] + b[d] + c[d]) / 3 + s * 0.5 * h * n[d] - origin[d]) / h));
    const [o1, o2] = [cell(1), cell(-1)];
    if (solid(o1[0], o1[1], o1[2]) && solid(o2[0], o2[1], o2[2])) continue;
    total += A;
    const lo = [0, 0, 0], hi = [0, 0, 0];
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.max(0, Math.floor((Math.min(a[d], b[d], c[d]) - 1.87 * h - origin[d]) / h));
      hi[d] = Math.min(dims[d] - 1, Math.floor((Math.max(a[d], b[d], c[d]) + 1.87 * h - origin[d]) / h));
    }
    let found = false;
    for (let k = lo[2]; k <= hi[2] && !found; k++)
      for (let j = lo[1]; j <= hi[1] && !found; j++)
        for (let i = lo[0]; i <= hi[0] && !found; i++) {
          if (!solid(i, j, k)) continue;
          for (let f = 0; f < 6; f++) {
            const [dx, dy, dz] = DIRS[f];
            if (solid(i + dx, j + dy, k + dz) || dx * n[0] + dy * n[1] + dz * n[2] < 0.25) continue;
            const fx = origin[0] + (i + 0.5 + 0.5 * dx) * h;
            const fy = origin[1] + (j + 0.5 + 0.5 * dy) * h;
            const fz = origin[2] + (k + 0.5 + 0.5 * dz) * h;
            if (pointTriangleDist2(fx, fy, fz, a, b, c) <= dmax2) { found = true; break; }
          }
        }
    if (!found) { out.push(t); missing += A; }
  }
  return { triangles: out, share: total > 0 ? missing / total : 0 };
}
