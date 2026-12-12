/**
 * Topology optimisation (generative design, stage 1): minimum compliance (maximum stiffness) for a given share of
 * the material, inside the part's own volume.
 *
 * SIMP (Bendsøe 1989; Sigmund 2001, "A 99 line topology optimization code"): every voxel element gets a density
 * x ∈ [0, 1]; its stiffness is E·(Emin + (1 − Emin)·ρ^p), ρ the filtered density (density filter with a linear hat
 * of radius R voxels, Bruns & Tortorelli 2001 – mesh-independent, no checkerboards). Objective: the sum of the
 * compliances fᵀu of all load cases; constraint Σ v_e ρ_e ≤ V* (v_e the element's volume share). Update by the
 * optimality criteria method (bisection on the Lagrange multiplier, move limit 0.2, damping ½).
 * The solver is the multigrid PCG of the analysis: only the element weights change, the coarse levels get the
 * averaged weights (reweightHierarchy) and every solve starts from the displacement of the previous design.
 *
 * Elements at supports and loads stay solid (passive): there the load is introduced. The self weight is not
 * part of the objective (it would depend on the design); the result is checked by the normal analysis.
 */
import { reweightHierarchy, solvePCG, type Level } from './fem';
import type { Vec3 } from './mesh';

export interface TopoOptions {
  /** share of the part's material that stays (0.05 … 0.95) */
  volume: number;
  /** filter radius in voxels (default 2: smallest members about 3 voxels thick) */
  radius?: number;
  /** maximum number of design iterations (default 60) */
  maxIter?: number;
  /** SIMP penalty (default 3) */
  penal?: number;
}

export interface TopoProgress {
  topoIt: number;
  topoMax: number;
  /** compliance relative to the full part (1 = as stiff as the full part, 2 = half as stiff) */
  topoC: number;
  /** share of the material (filtered densities) */
  topoVol: number;
  /** largest change of a density in the last iteration */
  topoChange: number;
  /** mean density along z (nx × ny), y (nx × nz) and x (ny × nz), for a live picture */
  topoProj?: { nx: number; ny: number; nz: number; xy: Float32Array; xz: Float32Array; yz: Float32Array };
}

export interface TopoResult {
  grid: { nx: number; ny: number; nz: number; h: number; origin: Vec3 };
  /** grid cell of every element and its final (filtered) density */
  elCell: Int32Array;
  rho: Float32Array;
  /** 1 = kept solid (support / load region) */
  passive: Uint8Array;
  target: number;
  /** share of the material kept (filtered densities, and of the solid voxels ≥ 0.5) */
  volume: number;
  volumeSolid: number;
  /** total compliance fᵀu (N·mm) of the full part and of the design; stiffness ratio = compliance0 / compliance */
  compliance0: number;
  compliance: number;
  history: { c: number; v: number; change: number }[];
  iterations: number;
  converged: boolean;
  /** surface of the voxels with density ≥ 0.5 (smoothed), mm */
  surface: { positions: Float32Array; indices: Uint32Array };
}

export interface TopoInput {
  levels: Level[];
  grid: { nx: number; ny: number; nz: number; h: number; origin: Vec3 };
  /** force vectors of the loaded cases */
  forces: Float64Array[];
  /** volume share of each element (fill fraction of the voxel) */
  elVol: Float64Array;
  /** nodes at supports and loads: the elements around them stay solid */
  keepNodes: Uint8Array;
  tol?: number;
}

const EMIN = 1e-3;

export function optimizeTopology(inp: TopoInput, opt: TopoOptions, progress?: (p: TopoProgress) => void): TopoResult {
  const { levels, grid, forces, elVol, keepNodes } = inp;
  const L0 = levels[0];
  const n = L0.nEl;
  const penal = opt.penal ?? 3;
  const R = Math.max(1, opt.radius ?? 2);
  const maxIter = Math.max(1, opt.maxIter ?? 80);
  const target = Math.min(0.95, Math.max(0.05, opt.volume));
  const tol = inp.tol ?? 1e-6;
  const base = Float64Array.from(L0.elW ?? new Float64Array(n).fill(1));
  const { nx, ny, nz } = grid;

  // passive elements: touching a support or load node
  const passive = new Uint8Array(n);
  for (let e = 0; e < n; e++) for (let a = 0; a < 8; a++) if (keepNodes[L0.elNodes[e * 8 + a]]) { passive[e] = 1; break; }

  // density filter (linear hat, radius R voxels) as a CSR matrix over the elements
  const cellEl = new Int32Array(nx * ny * nz).fill(-1);
  for (let e = 0; e < n; e++) cellEl[L0.elCell[e]] = e;
  const offs: [number, number, number, number][] = [];
  const r = Math.ceil(R) - 1;
  for (let k = -r; k <= r; k++) for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
    const d = Math.hypot(i, j, k);
    if (d < R) offs.push([i, j, k, R - d]);
  }
  const fPtr = new Int32Array(n + 1);
  const fIdx: number[] = [], fW: number[] = [];
  for (let e = 0; e < n; e++) {
    const c = L0.elCell[e];
    const ci = c % nx, cj = Math.floor(c / nx) % ny, ck = Math.floor(c / (nx * ny));
    for (const [i, j, k, w] of offs) {
      const a = ci + i, b = cj + j, cc = ck + k;
      if (a < 0 || b < 0 || cc < 0 || a >= nx || b >= ny || cc >= nz) continue;
      const q = cellEl[a + nx * (b + ny * cc)];
      if (q < 0) continue;
      fIdx.push(q);
      fW.push(w * elVol[q]);
    }
    fPtr[e + 1] = fIdx.length;
  }
  const FI = Int32Array.from(fIdx), FW = Float64Array.from(fW);
  const Hs = new Float64Array(n);
  for (let e = 0; e < n; e++) { let s = 0; for (let q = fPtr[e]; q < fPtr[e + 1]; q++) s += FW[q]; Hs[e] = s; }
  const filter = (x: Float64Array, out: Float64Array) => {
    for (let e = 0; e < n; e++) {
      if (passive[e]) { out[e] = 1; continue; }
      let s = 0;
      for (let q = fPtr[e]; q < fPtr[e + 1]; q++) s += FW[q] * x[FI[q]];
      out[e] = s / Hs[e];
    }
  };
  // chain rule: d/dx_j = Σ_i H_ij v_j / Hs_i · d/dρ_i  (H symmetric; FW holds H_ij v_j)
  const filterT = (g: Float64Array, out: Float64Array) => {
    out.fill(0);
    for (let e = 0; e < n; e++) {
      if (passive[e]) continue;
      const ge = g[e] / Hs[e];
      for (let q = fPtr[e]; q < fPtr[e + 1]; q++) out[FI[q]] += FW[q] * ge;
    }
  };

  let vTot = 0;
  for (let e = 0; e < n; e++) vTot += elVol[e];
  const vTarget = target * vTot;
  const volumeOf = (rho: Float64Array) => { let s = 0; for (let e = 0; e < n; e++) s += elVol[e] * rho[e]; return s; };

  // start: uniform density with the target volume (passive elements solid)
  let vPass = 0;
  for (let e = 0; e < n; e++) if (passive[e]) vPass += elVol[e];
  const x0 = Math.min(1, Math.max(0.05, (vTarget - vPass) / Math.max(1e-12, vTot - vPass)));
  const x = new Float64Array(n).fill(x0);
  for (let e = 0; e < n; e++) if (passive[e]) x[e] = 1;
  // Heaviside projection of the filtered field (threshold η = 0.5) with continuation on its sharpness β: without it
  // large grey regions remain, and cutting them at 0.5 breaks the structure apart
  let beta = 1, betaSince = 0;
  const ETA = 0.5, BETA_MAX = 16;
  const xt = new Float64Array(n), rho = new Float64Array(n), dH = new Float64Array(n);
  const project = (src: Float64Array, out: Float64Array, deriv?: Float64Array) => {
    const a = Math.tanh(beta * ETA), den = a + Math.tanh(beta * (1 - ETA));
    for (let e = 0; e < n; e++) {
      if (passive[e]) { out[e] = 1; if (deriv) deriv[e] = 0; continue; }
      const th = Math.tanh(beta * (src[e] - ETA));
      out[e] = (a + th) / den;
      if (deriv) deriv[e] = (beta * (1 - th * th)) / den;
    }
  };
  filter(x, xt);
  project(xt, rho, dH);

  // the full part first: reference compliance and warm start
  const us: Float64Array[] = [];
  let C0 = 0;
  for (const f of forces) {
    const s = solvePCG(levels, f, { tol });
    us.push(s.u);
    for (let i = 0; i < f.length; i++) C0 += f[i] * s.u[i];
  }

  const K1 = L0.K1, scale = L0.scale, en = L0.elNodes;
  const ue = new Float64Array(24);
  const energy = (u: Float64Array, out: Float64Array) => {
    for (let e = 0; e < n; e++) {
      for (let a = 0; a < 8; a++) {
        const n3 = en[e * 8 + a] * 3;
        ue[a * 3] = u[n3]; ue[a * 3 + 1] = u[n3 + 1]; ue[a * 3 + 2] = u[n3 + 2];
      }
      let s = 0;
      for (let i = 0; i < 24; i++) {
        let t = 0;
        const o = i * 24;
        for (let j = 0; j < 24; j++) t += K1[o + j] * ue[j];
        s += ue[i] * t;
      }
      out[e] += scale * s;
    }
  };

  const dc = new Float64Array(n), dcx = new Float64Array(n), dvx = new Float64Array(n), en0 = new Float64Array(n);
  const xNew = new Float64Array(n), xtNew = new Float64Array(n), rhoNew = new Float64Array(n), tmp = new Float64Array(n);
  const history: TopoResult['history'] = [];
  let C = C0, change = 1, it = 0, converged = false;
  const proj = () => projections(grid, L0.elCell, rho);

  for (it = 1; it <= maxIter; it++) {
    // stiffness of the current design
    const w = L0.elW!;
    for (let e = 0; e < n; e++) w[e] = base[e] * (EMIN + (1 - EMIN) * rho[e] ** penal);
    reweightHierarchy(levels);
    C = 0;
    en0.fill(0);
    forces.forEach((f, c) => {
      // the design update needs only a rough solution; the warm start keeps it cheap
      const s = solvePCG(levels, f, { tol: Math.max(tol, 1e-4), x0: us[c] });
      us[c] = s.u;
      for (let i = 0; i < f.length; i++) C += f[i] * s.u[i];
      energy(s.u, en0);
    });
    // dC/dρ_e = −p ρ^(p−1) (1 − Emin) base_e uᵀ K1 u · scale
    // chained through the projection (dρ/dx̃) and the filter
    for (let e = 0; e < n; e++) dc[e] = passive[e] ? 0 : -penal * rho[e] ** (penal - 1) * (1 - EMIN) * base[e] * en0[e] * dH[e];
    filterT(dc, dcx);
    for (let e = 0; e < n; e++) tmp[e] = elVol[e] * dH[e];
    filterT(tmp, dvx);
    // optimality criteria: x ← x · √(−dC/dx / (λ dV/dx)), bisection on λ for the volume
    let l1 = 0, l2 = 1e9;
    const move = 0.2;
    for (let b = 0; b < 80 && (l2 - l1) / (l1 + l2 + 1e-300) > 1e-6; b++) {
      const lm = 0.5 * (l1 + l2);
      for (let e = 0; e < n; e++) {
        if (passive[e]) { xNew[e] = 1; continue; }
        const be = Math.sqrt(Math.max(0, -dcx[e]) / (lm * Math.max(dvx[e], 1e-300)));
        xNew[e] = Math.max(0, Math.max(x[e] - move, Math.min(1, Math.min(x[e] + move, x[e] * be))));
      }
      filter(xNew, xtNew);
      project(xtNew, rhoNew);
      if (volumeOf(rhoNew) > vTarget) l1 = lm; else l2 = lm;
    }
    change = 0;
    for (let e = 0; e < n; e++) { change = Math.max(change, Math.abs(xNew[e] - x[e])); x[e] = xNew[e]; }
    filter(x, xt);
    project(xt, rho, dH);
    const v = volumeOf(rho) / vTot;
    history.push({ c: C, v, change });
    progress?.({
      topoIt: it, topoMax: maxIter, topoC: C / C0, topoVol: v, topoChange: change,
      ...(it % 2 === 1 || change < 0.01 ? { topoProj: proj() } : {}),
    });
    betaSince++;
    // settled for this sharpness: the stiffness hardly changes any more (grey elements may still flicker)
    const settled = (change < 0.01 && betaSince > 3) || (betaSince > 8 && Math.abs(history[it - 6].c - C) < 2e-3 * C);
    if (beta < BETA_MAX && (settled || betaSince >= (beta === 1 ? 30 : 12))) {
      beta *= 2;
      betaSince = 0;
      // the design itself is unchanged; only its projection gets sharper
      project(xt, rho, dH);
    } else if (beta >= BETA_MAX && settled) { converged = true; break; }
  }

  // leave the hierarchy as it was (the analysis data still refers to the full part)
  L0.elW!.set(base);
  reweightHierarchy(levels);

  let vSolid = 0;
  for (let e = 0; e < n; e++) if (rho[e] >= 0.5) vSolid += elVol[e];
  return {
    grid, elCell: Int32Array.from(L0.elCell), rho: Float32Array.from(rho), passive, target,
    volume: volumeOf(rho) / vTot, volumeSolid: vSolid / vTot,
    compliance0: C0, compliance: C, history, iterations: Math.min(it, maxIter), converged,
    surface: voxelSurface(grid, L0.elCell, rho, 0.5),
  };
}

/** mean density along each axis (empty cells count as 0) */
export function projections(grid: TopoInput['grid'], elCell: Int32Array, rho: ArrayLike<number>): NonNullable<TopoProgress['topoProj']> {
  const { nx, ny, nz } = grid;
  const xy = new Float32Array(nx * ny), xz = new Float32Array(nx * nz), yz = new Float32Array(ny * nz);
  for (let e = 0; e < elCell.length; e++) {
    const c = elCell[e];
    const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
    const r = rho[e];
    xy[i + nx * j] += r / nz;
    xz[i + nx * k] += r / ny;
    yz[j + ny * k] += r / nx;
  }
  // normalise to the darkest column so thin parts stay visible
  for (const a of [xy, xz, yz]) {
    let m = 0;
    for (const v of a) m = Math.max(m, v);
    if (m > 0) for (let i = 0; i < a.length; i++) a[i] /= m;
  }
  return { nx, ny, nz, xy, xz, yz };
}

// faces of a cell: corner offsets (i, j, k) counter-clockwise seen from outside, and the neighbour direction
const FACES: { d: [number, number, number]; c: [number, number, number][] }[] = [
  { d: [-1, 0, 0], c: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { d: [1, 0, 0], c: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  { d: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { d: [0, 1, 0], c: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
  { d: [0, 0, -1], c: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
  { d: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
];

/**
 * Two cells that touch only along an edge (the other two cells of their 2×2 block empty) would give an edge shared
 * by four triangles – not a valid closed surface. Such contacts are bridged by filling the denser of the two
 * empty cells (cells outside the part count as density −1).
 */
function closeDiagonalContacts(solid: Uint8Array, dens: Float32Array, nx: number, ny: number, nz: number): void {
  const at = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  // the 2×2 block spans two of the axes; u/v are the steps along them
  const planes: [number[], number[]][] = [[[1, 0, 0], [0, 1, 0]], [[1, 0, 0], [0, 0, 1]], [[0, 1, 0], [0, 0, 1]]];
  for (let pass = 0; pass < 10; pass++) {
    let changed = 0;
    for (const [u, v] of planes) {
      for (let k = 0; k + u[2] + v[2] < nz; k++) for (let j = 0; j + u[1] + v[1] < ny; j++) for (let i = 0; i + u[0] + v[0] < nx; i++) {
        const c00 = at(i, j, k), c10 = at(i + u[0], j + u[1], k + u[2]), c01 = at(i + v[0], j + v[1], k + v[2]);
        const c11 = at(i + u[0] + v[0], j + u[1] + v[1], k + u[2] + v[2]);
        let fill = -1;
        if (solid[c00] && solid[c11] && !solid[c10] && !solid[c01]) fill = dens[c10] >= dens[c01] ? c10 : c01;
        else if (solid[c10] && solid[c01] && !solid[c00] && !solid[c11]) fill = dens[c00] >= dens[c11] ? c00 : c11;
        if (fill >= 0) { solid[fill] = 1; changed++; }
      }
    }
    if (!changed) break;
  }
}

/**
 * Closed surface of the cells with density ≥ `iso`, smoothed with a few Taubin steps (λ|μ, Taubin 1995: smooths
 * the voxel steps without shrinking the shape). Vertices on several faces are shared.
 */
export function voxelSurface(grid: TopoInput['grid'], elCell: Int32Array, rho: ArrayLike<number>, iso: number, smooth = 8): TopoResult['surface'] {
  const { nx, ny, nz, h, origin } = grid;
  const solid = new Uint8Array(nx * ny * nz);
  const dens = new Float32Array(nx * ny * nz).fill(-1);
  for (let e = 0; e < elCell.length; e++) { dens[elCell[e]] = rho[e]; if (rho[e] >= iso) solid[elCell[e]] = 1; }
  closeDiagonalContacts(solid, dens, nx, ny, nz);
  const gx = nx + 1, gy = ny + 1;
  const vid = new Map<number, number>();
  const pos: number[] = [], idx: number[] = [];
  const vert = (i: number, j: number, k: number) => {
    const g = i + gx * (j + gy * k);
    let v = vid.get(g);
    if (v === undefined) {
      v = pos.length / 3;
      vid.set(g, v);
      pos.push(origin[0] + i * h, origin[1] + j * h, origin[2] + k * h);
    }
    return v;
  };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (!solid[i + nx * (j + ny * k)]) continue;
    for (const f of FACES) {
      const a = i + f.d[0], b = j + f.d[1], c = k + f.d[2];
      if (a >= 0 && b >= 0 && c >= 0 && a < nx && b < ny && c < nz && solid[a + nx * (b + ny * c)]) continue;
      const q = f.c.map(([di, dj, dk]) => vert(i + di, j + dj, k + dk));
      idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    }
  }
  const positions = Float32Array.from(pos);
  const nv = positions.length / 3;
  if (smooth > 0 && nv > 0) {
    // vertex neighbours from the triangle edges
    const nb: Set<number>[] = Array.from({ length: nv }, () => new Set());
    for (let t = 0; t < idx.length; t += 3)
      for (let a = 0; a < 3; a++) { const p = idx[t + a], q = idx[t + (a + 1) % 3]; nb[p].add(q); nb[q].add(p); }
    const tmp = new Float32Array(positions.length);
    const step = (f: number) => {
      for (let v = 0; v < nv; v++) {
        let sx = 0, sy = 0, sz = 0;
        for (const q of nb[v]) { sx += positions[q * 3]; sy += positions[q * 3 + 1]; sz += positions[q * 3 + 2]; }
        const m = nb[v].size || 1;
        for (let d = 0; d < 3; d++) {
          const avg = [sx, sy, sz][d] / m;
          tmp[v * 3 + d] = positions[v * 3 + d] + f * (avg - positions[v * 3 + d]);
        }
      }
      positions.set(tmp);
    };
    for (let s = 0; s < smooth; s++) { step(0.5); step(-0.53); }
  }
  return { positions, indices: Uint32Array.from(idx) };
}

/** Binary STL of an indexed surface (mm). */
export function binaryStl(surface: { positions: Float32Array; indices: Uint32Array }, name = 'BreakPoint generative design'): Uint8Array {
  const { positions: p, indices: ix } = surface;
  const nTri = ix.length / 3;
  const out = new Uint8Array(84 + nTri * 50);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < Math.min(80, name.length); i++) out[i] = name.charCodeAt(i) & 0x7f;
  dv.setUint32(80, nTri, true);
  let o = 84;
  for (let t = 0; t < nTri; t++) {
    const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (const v of [nx, ny, nz]) { dv.setFloat32(o, v, true); o += 4; }
    for (const q of [a, b, c]) for (let d = 0; d < 3; d++) { dv.setFloat32(o, p[q + d], true); o += 4; }
    o += 2;
  }
  return out;
}
