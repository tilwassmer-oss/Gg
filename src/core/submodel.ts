/**
 * Local refinement around the weak point (review D2.1), as a submodel: a box of the coarse grid around the most
 * utilised node is voxelized again with a finer voxel size. The nodes on the cut faces of the box get the
 * displacements of the coarse solution (trilinear), the inside is solved again – for the self weight and every load
 * case, so the what-if evaluation stays exact. Only the inner part of the box (one coarse voxel away from the cut
 * faces, where the interpolated boundary values have decayed) replaces the coarse nodes in the evaluation.
 *
 * The box must not contain a support or a load: there the boundary conditions would have to be mapped again. Then no
 * refinement is done (`skipped`).
 */
import { filterComponents, hexFor, nodalStress, sampleAtPoints, smoothNodal } from './analysis';
import { buildHierarchy, buildLevel, elasticForce, solveBlockPCG, type Level } from './fem';
import { cellWeights, extrapolateToSurface, THIN_RUN, type PrintStructure } from './fill';
import type { Material } from './materials';
import type { TriMesh, Vec3 } from './mesh';
import { cellFractions, voxelizeIn, type VoxelGrid } from './voxelize';

/** half size of the box in coarse voxels, and refinement factor */
export const PATCH_HALF = 5;
export const PATCH_FACTOR = 3;

export interface SubmodelInput {
  mesh: TriMesh;
  /** coarse grid (occupancy after removing floating parts) and its finest level */
  grid: VoxelGrid;
  occ: Uint8Array;
  L0: Level;
  /** coarse displacements per right-hand side */
  fields: Float64Array[];
  /** per right-hand side: body force (N per unit mass weight and direction), or null */
  bodyForce: (Vec3 | null)[];
  /** mass per unit cell weight of the coarse grid (t), for the body force */
  massPerWeight: number;
  material: Material;
  parts: { mesh: TriMesh; material: Material }[];
  print: PrintStructure | null;
  /** coarse node with the highest utilisation */
  centre: Vec3;
  /** positions (3 per point) of the support and load nodes: a box touching them is not refined */
  blocked: ArrayLike<number>;
  /** use the sub-voxel fill fractions (as the coarse model) */
  fractions: boolean;
  smoothPasses: number;
  tol: number;
}

export interface Submodel {
  /** evaluated box (inner part), mm */
  lo: Vec3;
  hi: Vec3;
  h: number;
  grid: VoxelGrid;
  L: Level;
  occ: Uint8Array;
  /** node coordinates (3 per node) */
  coords: Float32Array;
  /** 1 = node lies in the evaluated inner box */
  inner: Uint8Array;
  /** material per node (absent with one material) */
  part?: Uint8Array;
  /** stress (6 per node) and displacement (3 per node) per right-hand side */
  s: Float64Array[];
  u: Float64Array[];
  iterations: number;
}

export type SubmodelOutcome = Submodel | { skipped: 'blocked' | 'edge' | 'empty' | 'notConverged' };

export function runSubmodel(inp: SubmodelInput): SubmodelOutcome {
  const g = inp.grid, h = g.h;
  const hf = h / PATCH_FACTOR;
  // coarse cell range of the box
  const c0: number[] = [], n: number[] = [];
  const dimsC = [g.nx, g.ny, g.nz];
  for (let d = 0; d < 3; d++) {
    const ci = Math.round((inp.centre[d] - g.origin[d]) / h);
    const a = Math.max(0, ci - PATCH_HALF), b = Math.min(dimsC[d], ci + PATCH_HALF);
    c0.push(a);
    n.push(b - a);
  }
  if (n.some((x) => x < 3)) return { skipped: 'edge' };
  const lo: Vec3 = [0, 1, 2].map((d) => g.origin[d] + c0[d] * h) as Vec3;
  const hi: Vec3 = [0, 1, 2].map((d) => lo[d] + n[d] * h) as Vec3;
  // supports and loads must stay outside (with one coarse voxel margin)
  const B = inp.blocked;
  for (let q = 0; q < B.length; q += 3)
    if ([0, 1, 2].every((d) => B[q + d] > lo[d] - h && B[q + d] < hi[d] + h)) return { skipped: 'blocked' };

  const dims = n.map((x) => x * PATCH_FACTOR);
  // cut faces of the box: a face lies on the grid boundary unless that boundary is the coarse grid's own boundary
  const cut = [0, 1, 2].map((d) => [c0[d] > 0, c0[d] + n[d] < dimsC[d]]);
  // Voxelized with a margin beyond the cut faces: thin-wall weights and the wall zone of printed parts depend on
  // the material next to a cell, and the material continues beyond a cut face. Without the margin the cells at the
  // cut would count as surface (a stiff printed "wall" around the box, runs cut short as thin walls).
  const P = Math.max(THIN_RUN + 2, inp.print && inp.print.infill < 1 ? Math.ceil(inp.print.wall / hf) + 2 : 0);
  const padLo = cut.map((c) => (c[0] ? P : 0)), padHi = cut.map((c) => (c[1] ? P : 0));
  const dimsP = dims.map((x, d) => x + padLo[d] + padHi[d]);
  const fgP = voxelizeIn(inp.mesh, [0, 1, 2].map((d) => lo[d] - padLo[d] * hf) as Vec3, dimsP, hf);
  if (!inp.fractions) { delete fgP.frac; delete fgP.ends; }
  const [nx, ny, nz] = dims;
  const gx = nx + 1, gy = ny + 1;
  const onCut = (i: number, j: number, k: number) =>
    (cut[0][0] && i === 0) || (cut[0][1] && i === nx) || (cut[1][0] && j === 0) || (cut[1][1] && j === ny) ||
    (cut[2][0] && k === 0) || (cut[2][1] && k === nz);
  // keep only material connected to the outer faces of the margin (an unconnected piece would float)
  const [px, py, pz] = dimsP;
  const pgx = px + 1, pgy = py + 1;
  const cutNodes: number[] = [];
  for (let k = 0; k <= pz; k++)
    for (let j = 0; j <= py; j++)
      for (let i = 0; i <= px; i++)
        if ((cut[0][0] && i === 0) || (cut[0][1] && i === px) || (cut[1][0] && j === 0) || (cut[1][1] && j === py) ||
          (cut[2][0] && k === 0) || (cut[2][1] && k === pz)) cutNodes.push(i + pgx * (j + pgy * k));
  const occP = filterComponents(fgP, cutNodes).occ;
  const cwP = cellWeights(fgP, occP, inp.print);
  // crop the margin away
  const N = nx * ny * nz;
  const crop = <T extends Float32Array | Float64Array | Uint8Array>(src: T, per: number, make: (len: number) => T): T => {
    const out = make(N * per);
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const a = (i + padLo[0]) + px * ((j + padLo[1]) + py * (k + padLo[2]));
          const b = i + nx * (j + ny * k);
          for (let q = 0; q < per; q++) out[b * per + q] = src[a * per + q];
        }
    return out;
  };
  const occ = crop(occP, 1, (l) => new Uint8Array(l));
  const fg: VoxelGrid = {
    nx, ny, nz, h: hf, origin: lo, occ: crop(fgP.occ, 1, (l) => new Uint8Array(l)),
    ...(fgP.frac ? { frac: crop(fgP.frac, 1, (l) => new Float32Array(l)) } : {}),
    ...(fgP.ends ? { ends: crop(fgP.ends, 6, (l) => new Float32Array(l)) } : {}),
  };
  const cw = {
    geom: crop(cwP.geom, 1, (l) => new Float64Array(l)), stiff: crop(cwP.stiff, 1, (l) => new Float64Array(l)),
    mass: crop(cwP.mass, 1, (l) => new Float64Array(l)),
  };
  let any = false;
  for (let c = 0; c < occ.length && !any; c++) any = occ[c] === 1;
  if (!any) return { skipped: 'empty' };

  const mats = [inp.material, ...inp.parts.map((q) => q.material)];
  let cellMat: Uint8Array | null = null;
  if (inp.parts.length) {
    cellMat = new Uint8Array(occ.length);
    const pf = inp.parts.map((q) => cellFractions(q.mesh, fg));
    for (let c = 0; c < occ.length; c++) {
      if (!occ[c]) continue;
      let rest = fg.frac ? fg.frac[c] : 1;
      for (const f of pf) rest -= f[c];
      let best = 0, bv = rest;
      pf.forEach((f, q) => { if (f[c] > bv) { bv = f[c]; best = q + 1; } });
      cellMat[c] = best;
      cw.stiff[c] *= mats[best].E / inp.material.E;
    }
  }
  const hex = hexFor(inp.material.nu);
  const E = inp.material.E;
  const L = buildLevel(nx, ny, nz, hf, cw.stiff, hex.K, E, true);
  const elGeom = new Float64Array(L.nEl);
  for (let e = 0; e < L.nEl; e++) elGeom[e] = cw.geom[L.elCell[e]];
  let matInfo: { elE: Float64Array; elMat: Uint8Array; nodeMat: Uint8Array } | undefined;
  if (cellMat) {
    const nm = mats.length;
    const elMat = new Uint8Array(L.nEl), elE = new Float64Array(L.nEl);
    const share = new Float64Array(L.nNodes * nm);
    for (let e = 0; e < L.nEl; e++) {
      const m = cellMat[L.elCell[e]];
      elMat[e] = m;
      elE[e] = mats[m].E / E;
      for (let a = 0; a < 8; a++) share[L.elNodes[e * 8 + a] * nm + m] += elGeom[e];
    }
    const nodeMat = new Uint8Array(L.nNodes);
    for (let q = 0; q < L.nNodes; q++) {
      let best = 0;
      for (let m = 1; m < nm; m++) if (share[q * nm + m] > share[q * nm + best]) best = m;
      nodeMat[q] = best;
    }
    matInfo = { elE, elMat, nodeMat };
  }

  // boundary values: coarse displacement interpolated trilinearly (inactive coarse nodes left out)
  const cgx = g.nx + 1, cgy = g.ny + 1, cgz = g.nz + 1;
  const nDof = L.nNodes * 3;
  const uD = inp.fields.map(() => new Float64Array(nDof));
  const coords = new Float32Array(L.nNodes * 3);
  const inner = new Uint8Array(L.nNodes);
  const innerLo = [0, 1, 2].map((d) => (cut[d][0] ? PATCH_FACTOR : -1));
  const innerHi = [0, 1, 2].map((d) => (cut[d][1] ? dims[d] - PATCH_FACTOR : dims[d] + 1));
  for (let q = 0; q < L.nNodes; q++) {
    const gn = L.nodeGrid[q];
    const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
    coords[q * 3] = lo[0] + i * hf; coords[q * 3 + 1] = lo[1] + j * hf; coords[q * 3 + 2] = lo[2] + k * hf;
    const ijk = [i, j, k];
    if (ijk.every((v, d) => v >= innerLo[d] && v <= innerHi[d])) inner[q] = 1;
    if (!onCut(i, j, k)) continue;
    // coarse cell coordinates of the node
    const f = [c0[0] + i / PATCH_FACTOR, c0[1] + j / PATCH_FACTOR, c0[2] + k / PATCH_FACTOR];
    const b = f.map((x, d) => Math.min(Math.floor(x), [cgx, cgy, cgz][d] - 2));
    const t = f.map((x, d) => x - b[d]);
    let wsum = 0;
    const acc = inp.fields.map(() => [0, 0, 0]);
    for (let a = 0; a < 8; a++) {
      const ci = b[0] + (a & 1), cj = b[1] + ((a >> 1) & 1), ck = b[2] + (a >> 2);
      const node = inp.L0.gridToNode[ci + cgx * (cj + cgy * ck)];
      if (node < 0) continue;
      const w = ((a & 1) ? t[0] : 1 - t[0]) * (((a >> 1) & 1) ? t[1] : 1 - t[1]) * ((a >> 2) ? t[2] : 1 - t[2]);
      if (w <= 0) continue;
      wsum += w;
      inp.fields.forEach((u, r) => { for (let d = 0; d < 3; d++) acc[r][d] += w * u[node * 3 + d]; });
    }
    if (wsum < 1e-9) continue;
    for (let d = 0; d < 3; d++) L.fixed[q * 3 + d] = 1;
    acc.forEach((v, r) => { for (let d = 0; d < 3; d++) uD[r][q * 3 + d] = v[d] / wsum; });
  }

  // right-hand sides: body force minus the forces of the prescribed boundary values
  const massF = inp.massPerWeight / PATCH_FACTOR ** 3;
  const rhs = inp.fields.map((_, r) => {
    const f = new Float64Array(nDof);
    const bf = inp.bodyForce[r];
    if (bf) {
      for (let e = 0; e < L.nEl; e++) {
        const c = L.elCell[e];
        const dens = cellMat ? mats[cellMat[c]].density / inp.material.density : 1;
        const fn = (massF * cw.mass[c] * dens) / 8;
        for (let a = 0; a < 8; a++) {
          const n3 = L.elNodes[e * 8 + a] * 3;
          f[n3] += fn * bf[0]; f[n3 + 1] += fn * bf[1]; f[n3 + 2] += fn * bf[2];
        }
      }
    }
    const y = new Float64Array(nDof);
    elasticForce(L, uD[r], y);
    for (let i = 0; i < nDof; i++) f[i] = L.fixed[i] ? 0 : f[i] - y[i];
    return f;
  });
  const levels = buildHierarchy(L, hex.K, E);
  const sol = solveBlockPCG(levels, rhs, { tol: inp.tol });
  // an unconverged fine solution must not replace the coarse one
  if (sol.some((r) => !r.converged)) return { skipped: 'notConverged' };
  const u = sol.map((r, k) => {
    const w = r.u;
    for (let i = 0; i < nDof; i++) w[i] = L.fixed[i] ? uD[k][i] : w[i];
    return w;
  });
  const s = u.map((uu) => {
    const sn = smoothNodal(L, fg, occ, nodalStress(L, hex, E, uu, elGeom, matInfo), inp.smoothPasses, matInfo?.nodeMat);
    extrapolateToSurface(L, fg, occ, sn);
    return sn;
  });
  const innerLoMm: Vec3 = [0, 1, 2].map((d) => lo[d] + Math.max(0, innerLo[d]) * hf) as Vec3;
  const innerHiMm: Vec3 = [0, 1, 2].map((d) => lo[d] + Math.min(dims[d], innerHi[d]) * hf) as Vec3;
  return {
    lo: innerLoMm, hi: innerHiMm, h: hf, grid: fg, L, occ, coords, inner, part: matInfo?.nodeMat, s, u,
    iterations: Math.max(...sol.map((r) => r.iterations)),
  };
}

/** Values of the submodel at points (display vertices inside the box), like sampleAtPoints on the coarse grid. */
export function sampleSubmodel(sm: Submodel, positions: ArrayLike<number>, normals: ArrayLike<number>, fields: { data: ArrayLike<number>; comps: number }[]): Float32Array[] {
  return sampleAtPoints(positions, { ...sm.grid, occ: sm.occ }, sm.L, fields, { occ: sm.occ, normals });
}
