import { meshBBox, type BBox, type TriMesh, type Vec3 } from './mesh';

/** Regular voxel grid. Cell (i,j,k) spans origin + [i,i+1]*h etc. */
export interface VoxelGrid {
  nx: number;
  ny: number;
  nz: number;
  h: number;
  origin: Vec3;
  /** 1 = solid, index i + nx*(j + ny*k) */
  occ: Uint8Array;
}

export function cellIndex(g: VoxelGrid, i: number, j: number, k: number): number {
  return i + g.nx * (j + g.ny * k);
}

export function countSolid(g: VoxelGrid): number {
  let n = 0;
  for (let i = 0; i < g.occ.length; i++) n += g.occ[i];
  return n;
}

/**
 * Voxel edge length that gives roughly `target` solid voxels for a part of the given volume.
 * If the bounding box is given, h is adjusted so that the thinnest extent is an exact multiple
 * of h (axis-aligned plates and beams are then represented exactly in thickness).
 */
export function voxelSizeForTarget(volume: number, target: number, bbox?: BBox): number {
  const h = Math.cbrt(Math.abs(volume) / target);
  if (!bbox) return h;
  const minDim = Math.min(bbox.max[0] - bbox.min[0], bbox.max[1] - bbox.min[1], bbox.max[2] - bbox.min[2]);
  if (!(minDim > 0)) return h;
  return minDim / Math.max(1, Math.round(minDim / h));
}

/**
 * Voxelize a closed triangle mesh: a cell is solid if its centre lies inside the mesh
 * (ray parity along +z through each (x,y) column centre).
 */
export function voxelize(m: TriMesh, h: number): VoxelGrid {
  const bb = meshBBox(m);
  const dims = [0, 0, 0];
  const origin: Vec3 = [0, 0, 0];
  for (let d = 0; d < 3; d++) {
    const L = bb.max[d] - bb.min[d];
    // nearest cell count: the voxel body is then within ±h/2 of the true extent (not always larger)
    const n = Math.max(1, Math.round(L / h));
    dims[d] = n;
    origin[d] = bb.min[d] - (n * h - L) / 2;
  }
  const [nx, ny, nz] = dims;
  const occ = new Uint8Array(nx * ny * nz);
  const cols: (number[] | undefined)[] = new Array(nx * ny);

  // Tiny irrational offset of the ray so that it never hits edges/vertices exactly.
  const ex = h * 1.3e-5 * Math.SQRT2, ey = h * 1.1e-5 * Math.PI;
  const p = m.positions, ix = m.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cx = p[c], cy = p[c + 1], cz = p[c + 2];
    const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area2 === 0) continue; // vertical triangle, parallel to ray
    const minx = Math.min(ax, bx, cx), maxx = Math.max(ax, bx, cx);
    const miny = Math.min(ay, by, cy), maxy = Math.max(ay, by, cy);
    const i0 = Math.max(0, Math.ceil((minx - ex - origin[0]) / h - 0.5));
    const i1 = Math.min(nx - 1, Math.floor((maxx - ex - origin[0]) / h - 0.5));
    const j0 = Math.max(0, Math.ceil((miny - ey - origin[1]) / h - 0.5));
    const j1 = Math.min(ny - 1, Math.floor((maxy - ey - origin[1]) / h - 0.5));
    for (let j = j0; j <= j1; j++) {
      const y = origin[1] + (j + 0.5) * h + ey;
      for (let i = i0; i <= i1; i++) {
        const x = origin[0] + (i + 0.5) * h + ex;
        // Barycentric coordinates in xy projection
        const w0 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area2;
        const w1 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area2;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * az + w1 * bz + w2 * cz;
        const ci = i + nx * j;
        (cols[ci] ??= []).push(z);
      }
    }
  }

  for (let ci = 0; ci < cols.length; ci++) {
    const zs = cols[ci];
    if (!zs || zs.length < 2) continue;
    zs.sort((u, v) => u - v);
    const n = zs.length - (zs.length % 2); // drop unmatched hit of open meshes
    const i = ci % nx, j = (ci - i) / nx;
    for (let s = 0; s < n; s += 2) {
      const k0 = Math.max(0, Math.ceil((zs[s] - origin[2]) / h - 0.5));
      const k1 = Math.min(nz - 1, Math.floor((zs[s + 1] - origin[2]) / h - 0.5));
      for (let k = k0; k <= k1; k++) occ[i + nx * (j + ny * k)] = 1;
    }
  }
  return { nx, ny, nz, h, origin, occ };
}
