/**
 * Sub-voxel geometry and print structure.
 *
 * - Fill fractions: a solid cell that is only partly inside the part gets its fill fraction as stiffness and
 *   mass weight; the material of partly filled cells that are not solid (less than half filled) is lumped onto
 *   their solid face neighbours. Wall thicknesses that are no multiple of the voxel size are thus represented
 *   with the right stiffness instead of being rounded to whole voxels.
 * - Surface extrapolation: stresses of nodes on flat voxel faces are extrapolated linearly (along the face
 *   normal) from the voxel surface to the real surface, whose position follows from the fill fractions.
 * - Print structure: solid walls of a given thickness along the surface, sparse infill inside with reduced
 *   stiffness and mass (stresses are evaluated as material stress, i.e. from the strain, see analysis.ts).
 */
import type { Level } from './fem';
import type { VoxelGrid } from './voxelize';

export interface PrintStructure {
  /** thickness of the solid walls (perimeters / top and bottom layers), mm */
  wall: number;
  /** infill density 0..1 (1 = solid) */
  infill: number;
}

/** Stiffness of sparse infill relative to solid material per unit density (grid / rectilinear, averaged over directions). */
export const INFILL_STIFFNESS = 0.5;

export interface CellWeights {
  /** geometric weight per cell (fill fraction incl. lumped neighbours), 0 for empty cells */
  geom: Float64Array;
  /** stiffness weight per cell (geometry × print structure) */
  stiff: Float64Array;
  /** mass weight per cell (geometry × print structure) */
  mass: Float64Array;
}

export function cellWeights(g: VoxelGrid, occ: Uint8Array, print: PrintStructure | null): CellWeights {
  const { nx, ny, nz } = g;
  const N = nx * ny * nz;
  const frac = g.frac;
  const geom = new Float64Array(N);
  for (let c = 0; c < N; c++) if (occ[c]) geom[c] = frac ? Math.max(frac[c], 0.5) : 1;
  if (frac) {
    // lump the material of partly filled empty cells onto their solid face neighbours
    for (let c = 0; c < N; c++) {
      if (occ[c] || g.occ[c] || !(frac[c] > 0.02)) continue;
      const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
      const nb: number[] = [];
      if (i > 0 && occ[c - 1]) nb.push(c - 1);
      if (i < nx - 1 && occ[c + 1]) nb.push(c + 1);
      if (j > 0 && occ[c - nx]) nb.push(c - nx);
      if (j < ny - 1 && occ[c + nx]) nb.push(c + nx);
      if (k > 0 && occ[c - nx * ny]) nb.push(c - nx * ny);
      if (k < nz - 1 && occ[c + nx * ny]) nb.push(c + nx * ny);
      for (const d of nb) geom[d] += frac[c] / nb.length;
    }
  }
  const stiff = frac && g.ends ? runWeights(g, occ, geom) : Float64Array.from(geom);
  const mass = Float64Array.from(geom);
  if (print && print.infill < 1) {
    const depth = surfaceDepth(g, occ);
    const h = g.h;
    const rho = Math.max(0, Math.min(1, print.infill));
    const kInf = INFILL_STIFFNESS * rho;
    for (let c = 0; c < N; c++) {
      if (!occ[c]) continue;
      // share of the cell within the wall zone (depth of its centre below the surface ± h/2)
      const share = Math.max(0, Math.min(1, (print.wall - (depth[c] - h / 2)) / h));
      stiff[c] *= share + (1 - share) * kInf;
      mass[c] = geom[c] * (share + (1 - share) * rho);
    }
  }
  return { geom, stiff, mass };
}

/**
 * Stiffness weights from the real wall thicknesses. Along each axis, every run of solid cells is a "wall" whose
 * real thickness follows from the fill fractions at its two ends (surface offset δ per end, |δ| ≤ ½ voxel).
 * The end cells are weighted so that their second moment about the run centre equals that of the real material
 * (bending stiffness of the wall exact). A single-cell run gets (1 + δ₁ + δ₂)², between membrane (linear) and
 * bending (cubic). Contributions of the three axes add up. Only thin runs (≤ THIN_RUN cells) are treated this way:
 * in thick material, and at curved or oblique surfaces where the axis rays meet the surface at a grazing angle, the
 * cell simply carries its volume fraction (area exact), which keeps notch stresses at holes unbiased.
 */
export const THIN_RUN = 8;

function runWeights(g: VoxelGrid, occ: Uint8Array, geom: Float64Array): Float64Array {
  const { nx, ny, nz } = g;
  const w = new Float64Array(nx * ny * nz);
  const hits = new Uint8Array(nx * ny * nz);
  for (let c = 0; c < w.length; c++) if (occ[c]) w[c] = 1;
  const dims = [nx, ny, nz], strides = [1, nx, nx * ny];
  for (let ax = 0; ax < 3; ax++) {
    const n = dims[ax], st = strides[ax];
    const o1 = (ax + 1) % 3, o2 = (ax + 2) % 3;
    for (let b = 0; b < dims[o2]; b++)
      for (let a = 0; a < dims[o1]; a++) {
        const base = a * strides[o1] + b * strides[o2];
        let q = 0;
        while (q < n) {
          if (!occ[base + q * st]) { q++; continue; }
          let e = q;
          while (e + 1 < n && occ[base + (e + 1) * st]) e++;
          const m = e - q + 1;
          const ends = g.ends!;
          const dLo = Math.max(-0.5, Math.min(0.5, ends[(base + q * st) * 6 + ax * 2])) || 0;
          const dHi = Math.max(-0.5, Math.min(0.5, ends[(base + e * st) * 6 + ax * 2 + 1])) || 0;
          if (m > THIN_RUN) { q = e + 1; continue; }
          hits[base + q * st] |= 1 << ax; hits[base + e * st] |= 1 << ax;
          if (m === 1) {
            w[base + q * st] += (1 + dLo + dHi) ** 2 - 1;
          } else {
            const y0 = m / 2 - 1; // inner face of an end cell, from the run centre, in voxels
            const den = (y0 + 1) ** 3 - y0 ** 3;
            w[base + q * st] += ((y0 + 1 + dLo) ** 3 - y0 ** 3) / den - 1;
            w[base + e * st] += ((y0 + 1 + dHi) ** 3 - y0 ** 3) / den - 1;
          }
          q = e + 1;
        }
      }
  }
  // cells that end no thin run (thick material, oblique or curved surfaces) carry their volume fraction
  for (let c = 0; c < w.length; c++) if (occ[c] && !hits[c]) w[c] = geom[c];
  for (let c = 0; c < w.length; c++) if (occ[c]) w[c] = Math.max(0.2, w[c]);
  return w;
}

/**
 * Depth of each solid cell centre below the part surface in mm: exact Euclidean distance transform to the
 * nearest empty cell (outside the grid counts as empty), corrected by the cell's own fill fraction.
 */
export function surfaceDepth(g: VoxelGrid, occ: Uint8Array): Float64Array {
  const { nx, ny, nz, h } = g;
  const N = nx * ny * nz;
  const INF = 1e20;
  // squared distance (in cells) to the nearest empty cell centre; padding = empty
  const d2 = new Float64Array(N);
  for (let c = 0; c < N; c++) d2[c] = occ[c] ? INF : 0;
  const pass = (len: number, stride: number, starts: number[]) => {
    const f = new Float64Array(len + 2), out = new Float64Array(len + 2);
    const v = new Int32Array(len + 2), z = new Float64Array(len + 3);
    for (const s0 of starts) {
      // padded line: index 0 and len+1 are empty
      f[0] = 0; f[len + 1] = 0;
      for (let q = 0; q < len; q++) f[q + 1] = d2[s0 + q * stride];
      edt1d(f, len + 2, out, v, z);
      for (let q = 0; q < len; q++) d2[s0 + q * stride] = out[q + 1];
    }
  };
  const starts = (fix: (a: number, b: number) => number, na: number, nb: number) => {
    const s: number[] = [];
    for (let b = 0; b < nb; b++) for (let a = 0; a < na; a++) s.push(fix(a, b));
    return s;
  };
  pass(nx, 1, starts((j, k) => nx * (j + ny * k), ny, nz));
  pass(ny, nx, starts((i, k) => i + nx * ny * k, nx, nz));
  pass(nz, nx * ny, starts((i, j) => i + nx * j, nx, ny));
  const depth = new Float64Array(N);
  const frac = g.frac;
  for (let c = 0; c < N; c++) {
    if (!occ[c]) continue;
    const dist = Math.sqrt(d2[c]);
    // distance from the centre to the voxel surface is (dist − ½)h; a partly filled boundary cell's material
    // ends earlier by (1 − frac)h
    const own = frac && dist <= 1.0001 ? 1 - Math.min(1, frac[c]) : 0;
    depth[c] = Math.max(0, (dist - 0.5 - own) * h);
  }
  return depth;
}

/** 1-D squared Euclidean distance transform (Felzenszwalb & Huttenlocher). */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/**
 * Extrapolate nodal stresses (6 per node, in place) from the voxel surface to the real surface. Only nodes on
 * flat voxel faces (one normal axis) are corrected: σ += δ (σ − σ_inner), where δ is the mean offset of the real
 * surface from the voxel face over the adjacent solid cells (voxel lengths, positive outwards, |δ| ≤ ½) and
 * σ_inner the stress of the next node inwards.
 */
export function extrapolateToSurface(L: Level, g: VoxelGrid, occ: Uint8Array, s: Float64Array): void {
  const ends = g.ends;
  if (!ends) return;
  const { nx, ny, nz } = g;
  const gx = nx + 1, gy = ny + 1;
  const solid = (ci: number, cj: number, ck: number) =>
    !(ci < 0 || cj < 0 || ck < 0 || ci >= nx || cj >= ny || ck >= nz) && occ[ci + nx * (cj + ny * ck)] === 1;
  const corr: [number, number, number][] = [];
  for (let n = 0; n < L.nNodes; n++) {
    const gn = L.nodeGrid[n];
    const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
    const nv = [0, 0, 0];
    let empty = 0;
    for (let a = 0; a < 8; a++) {
      const ox = a & 1, oy = (a >> 1) & 1, oz = a >> 2;
      if (!solid(i - 1 + ox, j - 1 + oy, k - 1 + oz)) {
        empty++;
        nv[0] += ox - 0.5; nv[1] += oy - 0.5; nv[2] += oz - 0.5;
      }
    }
    if (empty !== 4) continue; // flat face: exactly the 4 cells on one side are empty
    let axis = -1;
    for (let d = 0; d < 3; d++) if (Math.abs(nv[d]) > 1.99) axis = d;
    if (axis < 0) continue;
    const sgn = nv[axis] > 0 ? 1 : -1;
    // mean surface offset of the 4 inner cells along the normal (directional, from the axis rays)
    let off = 0, cnt = 0;
    for (let a = 0; a < 8; a++) {
      const o = [a & 1, (a >> 1) & 1, a >> 2];
      if ((o[axis] === 1) === (sgn > 0)) continue; // outer cell
      const ci = i - 1 + o[0], cj = j - 1 + o[1], ck = k - 1 + o[2];
      if (!solid(ci, cj, ck)) continue;
      off += ends[(ci + nx * (cj + ny * ck)) * 6 + axis * 2 + (sgn > 0 ? 1 : 0)];
      cnt++;
    }
    if (!cnt) continue;
    const delta = Math.max(-0.5, Math.min(0.5, off / cnt));
    if (Math.abs(delta) < 1e-3) continue;
    const step = axis === 0 ? 1 : axis === 1 ? gx : gx * gy;
    const m = L.gridToNode[gn - sgn * step];
    if (m === undefined || m < 0) continue;
    corr.push([n, m, delta]);
  }
  const src = Float64Array.from(s);
  for (const [n, m, delta] of corr)
    for (let r = 0; r < 6; r++) s[n * 6 + r] = src[n * 6 + r] + delta * (src[n * 6 + r] - src[m * 6 + r]);
}
