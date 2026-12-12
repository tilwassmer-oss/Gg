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
  /** filled volume fraction of each cell (0..1); absent = occ */
  frac?: Float32Array;
  /**
   * per cell, axis and side (index cell*6 + axis*2 + side, side 0 = low, 1 = high): mean offset of the real
   * surface from the voxel face at the end of a run of solid cells, in voxels (positive = material extends
   * beyond the face); 0 where the cell is not at a run end
   */
  ends?: Float32Array;
  /** stiffness weight per cell (set by the analysis), used to share surface loads among partly filled cells */
  weight?: Float64Array;
  /**
   * occupancy for placing supports and loads on the part's surface (generative design with an extended design
   * space: the part's faces then lie inside the solid grid); absent = occ
   */
  bcOcc?: Uint8Array;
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

/** Sub-rays per cell edge for the fill fractions (SUB² rays per cell column). */
export const SUB = 4;

/** Fill fraction per cell from the z rays (SUB² rays per cell column). */
function fractionsFromRays(zc: { ra: number; iv: (number[] | undefined)[] }, nx: number, ny: number, nz: number): Float32Array {
  const S = SUB, wRay = 1 / (S * S);
  const frac = new Float32Array(nx * ny * nz);
  for (let r = 0; r < zc.iv.length; r++) {
    const iv = zc.iv[r];
    if (!iv) continue;
    const ci = Math.floor((r % zc.ra) / S) + nx * Math.floor(Math.floor(r / zc.ra) / S);
    for (let q = 0; q < iv.length; q += 2) {
      const a = Math.max(0, iv[q]), b = Math.min(nz, iv[q + 1]);
      for (let k = Math.floor(a); k < b; k++) {
        const ov = Math.min(b, k + 1) - Math.max(a, k);
        if (ov > 0) frac[ci + nx * ny * k] += ov * wRay;
      }
    }
  }
  for (let c = 0; c < frac.length; c++) if (frac[c] > 1) frac[c] = 1;
  return frac;
}

/** Fill fraction of each cell of grid `g` covered by mesh `m` (used to give the cells of a body its material). */
export function cellFractions(m: TriMesh, g: Pick<VoxelGrid, 'nx' | 'ny' | 'nz' | 'h' | 'origin'>): Float32Array {
  return fractionsFromRays(castRays(m, g.origin, [g.nx, g.ny, g.nz], g.h, 2), g.nx, g.ny, g.nz);
}

/**
 * Inside intervals along rays parallel to `axis`, SUB×SUB rays per cell column. Returns per ray (index
 * a + ra*b over the two other axes in cyclic order) the flat list [z0, z1, z0, z1, ...] in cell units along
 * the axis. Along each ray the winding number is counted (entering/leaving by the triangle's facing), so
 * overlapping or touching bodies are united; rays whose winding does not return to zero (open or inconsistently
 * oriented meshes) fall back to parity.
 */
function castRays(m: TriMesh, origin: Vec3, dims: number[], h: number, axis: number): { ra: number; rb: number; iv: (number[] | undefined)[] } {
  const A = (axis + 1) % 3, B = (axis + 2) % 3;
  const S = SUB, hs = h / S;
  const ra = dims[A] * S, rb = dims[B] * S;
  const hits: (number[] | undefined)[] = new Array(ra * rb);
  // tiny irrational offsets so that rays never hit edges/vertices exactly
  const ea = h * 1.3e-5 * Math.SQRT2, eb = h * 1.1e-5 * Math.PI;
  const p = m.positions, ix = m.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ax = p[a + A], ay = p[a + B], az = p[a + axis];
    const bx = p[b + A], by = p[b + B], bz = p[b + axis];
    const cx = p[c + A], cy = p[c + B], cz = p[c + axis];
    const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area2 === 0) continue; // parallel to the rays
    const minx = Math.min(ax, bx, cx), maxx = Math.max(ax, bx, cx);
    const miny = Math.min(ay, by, cy), maxy = Math.max(ay, by, cy);
    const i0 = Math.max(0, Math.ceil((minx - ea - origin[A]) / hs - 0.5));
    const i1 = Math.min(ra - 1, Math.floor((maxx - ea - origin[A]) / hs - 0.5));
    const j0 = Math.max(0, Math.ceil((miny - eb - origin[B]) / hs - 0.5));
    const j1 = Math.min(rb - 1, Math.floor((maxy - eb - origin[B]) / hs - 0.5));
    for (let j = j0; j <= j1; j++) {
      const y = origin[B] + (j + 0.5) * hs + eb;
      for (let i = i0; i <= i1; i++) {
        const x = origin[A] + (i + 0.5) * hs + ea;
        const w0 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area2;
        const w1 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area2;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * az + w1 * bz + w2 * cz;
        // (A, B, axis) is a right-handed cyclic permutation: area2 > 0 = facing +axis = leaving the body
        (hits[i + ra * j] ??= []).push((z - origin[axis]) / h, area2 > 0 ? -1 : 1);
      }
    }
  }
  const iv: (number[] | undefined)[] = new Array(ra * rb);
  for (let r = 0; r < hits.length; r++) {
    const hr = hits[r];
    if (!hr || hr.length < 4) continue;
    const order = Array.from({ length: hr.length / 2 }, (_, q) => q).sort((u, v) => hr[2 * u] - hr[2 * v]);
    const zs = order.map((q) => hr[2 * q]);
    const out: number[] = [];
    let w = 0;
    for (const q of order) w += hr[2 * q + 1];
    if (w === 0) {
      for (let s = 0; s < order.length - 1; s++) {
        w += hr[2 * order[s] + 1];
        if (w !== 0) {
          if (out.length && out[out.length - 1] === zs[s]) out[out.length - 1] = zs[s + 1];
          else out.push(zs[s], zs[s + 1]);
        }
      }
    } else {
      const n = zs.length - (zs.length % 2); // parity; drop unmatched hit of open meshes
      for (let s = 0; s < n; s += 2) out.push(zs[s], zs[s + 1]);
    }
    if (out.length) iv[r] = out;
  }
  return { ra, rb, iv };
}

/**
 * Voxelize a closed triangle mesh. The filled volume fraction of every cell is measured with SUB×SUB rays per
 * cell column (exact along the ray); a cell counts as solid if it is at least half filled. Rays along all three
 * axes also give, for every solid cell at the end of a run along an axis, the mean offset of the real surface
 * from the voxel face (`ends`), used for the stiffness of walls that are no multiple of the voxel size.
 */
export function voxelize(m: TriMesh, h: number): VoxelGrid {
  const bb = meshBBox(m);
  const dims = [0, 0, 0];
  const origin: Vec3 = [0, 0, 0];
  for (let d = 0; d < 3; d++) {
    const L = bb.max[d] - bb.min[d];
    // enough cells to contain the part (centred); partly filled boundary cells are handled by the fill fractions
    const n = Math.max(1, Math.ceil(L / h - 1e-6));
    dims[d] = n;
    origin[d] = bb.min[d] - (n * h - L) / 2;
  }
  return voxelizeIn(m, origin, dims, h);
}

/** Voxelize the part of mesh `m` inside the box origin + [0, dims]·h (used for the local fine patch, review D2.1). */
export function voxelizeIn(m: TriMesh, origin: Vec3, dims: number[], h: number): VoxelGrid {
  const [nx, ny, nz] = dims;
  const N = nx * ny * nz;
  const strides = [1, nx, nx * ny];
  const S = SUB;
  const zc = castRays(m, origin, dims, h, 2);
  const frac = fractionsFromRays(zc, nx, ny, nz);
  const occ = new Uint8Array(N);
  for (let c = 0; c < N; c++) if (frac[c] >= 0.5 - 1e-6) occ[c] = 1;
  // surface offsets at run ends: per cell, axis and side (lo = 0, hi = 1): sum of offsets and ray counts
  const endSum = new Float32Array(N * 6), endCnt = new Uint16Array(N * 6);
  for (let ax = 0; ax < 3; ax++) {
    const cast = ax === 2 ? zc : castRays(m, origin, dims, h, ax);
    const A = (ax + 1) % 3, B = (ax + 2) % 3, n = dims[ax];
    for (let r = 0; r < cast.iv.length; r++) {
      const iv = cast.iv[r];
      if (!iv) continue;
      const base = Math.floor((r % cast.ra) / S) * strides[A] + Math.floor(Math.floor(r / cast.ra) / S) * strides[B];
      const solid = (k: number) => k >= 0 && k < n && occ[base + k * strides[ax]] === 1;
      for (let q = 0; q < iv.length; q++) {
        const z = iv[q], hi = q % 2 === 1;
        // the voxel face nearest to the real surface point, with solid inside and empty outside
        const f = Math.round(z);
        const inner = hi ? f - 1 : f, outer = hi ? f : f - 1;
        if (!solid(inner) || solid(outer) || Math.abs(z - f) > 0.5) continue;
        const slot = (base + inner * strides[ax]) * 6 + ax * 2 + (hi ? 1 : 0);
        endSum[slot] += hi ? z - f : f - z;
        endCnt[slot]++;
      }
    }
  }
  const ends = new Float32Array(N * 6);
  for (let i = 0; i < ends.length; i++) if (endCnt[i]) ends[i] = endSum[i] / endCnt[i];
  return { nx, ny, nz, h, origin, occ, frac, ends };
}
