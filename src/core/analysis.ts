/**
 * Full analysis pipeline: mesh + boundary conditions + material -> safety assessment.
 * Units: mm, N, MPa, t/mm³.
 */
import { cellWeights, extrapolateToSurface, type PrintStructure } from './fill';
import { gridNodeIndex, surfaceNodeData, unmappedTriangles } from './bc';
import { DEFAULT_LIMITS, type Limits, type Rating } from './evaluate';
import { evaluateScenario, RESULT_VERSION, type CaseFields, type CaseInfo, type ResultData } from './whatif';
import { buildHierarchy, buildLevel, elasticForce, setPenalty, solveBlockPCG, solvePCG, type Level, type MatvecPool } from './fem';
import { distributeLoad, loadIsActive, loadMagnitude, type LoadInput } from './loads';
import { beddingModulus, mapSupport, PENALTY_ALPHA, rigidRank, type SupportInput } from './supports';
import { buildHex8, type Hex8 } from './hex8';
import { vonMises6 } from './tensor';
import { allowableStress, compressionRatio, DEFAULT_LAYER_FACTOR, densityToTonPerMm3, flowCurve, G_MM_S2, printable, type Material } from './materials';
import { runBuckling } from './buckling';
import { stampForces } from './stamp';
import { runNonlinear, type NLMaterial } from './nonlinear';
import { cylinderFit, meshBBox, meshVolume, subdivideForDisplay, type TriMesh, type Vec3 } from './mesh';
import { runSubmodel, sampleSubmodel } from './submodel';
import { cellFractions, countSolid, voxelize, voxelizeIn, voxelSizeForTarget, type VoxelGrid } from './voxelize';
import { bcSymmetric, computeTags, designSpaceMesh, mirrorGroups } from './gd/setup';
import { optimizeTopology, type TopoOptions, type TopoProgress, type TopoResult } from './topopt';

export type Mode = 'fast' | 'accurate';

/** Target number of solid voxels per mode. */
export const MODE_TARGET: Record<Mode, number> = { fast: 25_000, accurate: 200_000 };

export type { LoadInput } from './loads';

export interface AnalysisInput {
  mesh: TriMesh;
  material: Material;
  mode?: Mode;
  /** target number of voxels (overrides mode) */
  targetVoxels?: number;
  /** explicit voxel size in mm (overrides mode and targetVoxels) */
  voxelSize?: number;
  /** names of the load cases (LoadInput.case indexes into it); default one case */
  caseNames?: string[];
  /** shorthand: triangles of a 'fixed' support */
  fixed?: number[];
  supports?: SupportInput[];
  loads: LoadInput[];
  selfWeight: boolean;
  gravity?: Vec3;
  limits?: Limits;
  tol?: number;
  /** penalty stiffness factor for slide/pin supports (default PENALTY_ALPHA) */
  penaltyAlpha?: number;
  /** smoothing passes of the nodal stress for evaluation (default SMOOTH_PASSES) */
  smoothPasses?: number;
  /** printed walls + sparse infill; null/absent = solid part */
  print?: PrintStructure | null;
  /** use the sub-voxel fill fractions (default true; false = plain voxel body, for comparisons) */
  fractions?: boolean;
  /**
   * Bodies with their own material (review D2.4). Every solid cell takes the material of the body that fills most
   * of it; cells of no listed body have `material`. Bodies are bonded where they touch.
   */
  parts?: AnalysisPart[];
  /**
   * Local refinement around the weak point (review D2.1): the region around the most utilised spot is solved again
   * with a third of the voxel size (submodel, boundary values from the coarse solution).
   */
  refine?: boolean;
  /** result surface for display: sample spacing in voxel edges (default 1.5) and triangle cap (default 300 000) */
  display?: { spacing: number; maxTriangles: number };
  /** layer direction of a printed part: the refinement then follows the weak point including layer adhesion */
  printDir?: Vec3 | null;
  /**
   * Non-linear analysis of one load case up to failure (load stepping, self weight constant): plasticity
   * (von Mises, hardening up to Rm, fracture at the elongation at break) and/or large deformations.
   */
  nonlinear?: NonlinearOptions | null;
  /** linear buckling analysis of every loaded case (critical load factor and mode) */
  buckling?: boolean;
}

export interface NonlinearOptions {
  plastic: boolean;
  geometric: boolean;
  /** load case that is increased (default 0) */
  caseIndex?: number;
  /** stop at this load factor of the case instead of searching the failure load */
  upTo?: number;
}

export interface AnalysisPart {
  name: string;
  mesh: TriMesh;
  material: Material;
}

export const SMOOTH_PASSES = 1;
/** Radius of the zone around clamps and load patches excluded from the evaluation, in fast-mode voxels. */
export const EXCLUDE_FAST_VOXELS = 2;

export type Stage = 'voxelize' | 'setup' | 'solveLoad' | 'solveWeight' | 'post' | 'buckling' | 'nonlinear' | 'topo' | 'geometry';
/** live figures for the progress display (all optional; a later message only carries what changed) */
export interface ProgressInfo {
  /** solid voxels / voxel edge, mm */
  voxels?: number;
  voxelSize?: number;
  /** unknowns of the finite-element system and multigrid levels */
  dofs?: number;
  levels?: number;
  /** current CG iteration and relative residual of the linear solve */
  cgIt?: number;
  residual?: number;
  /** buckling: case being solved (from 1) of n */
  bkCase?: number;
  bkCases?: number;
  /** non-linear: load step, factor tried, last equilibrium (factor, utilisation, max displacement mm), step cuts */
  nlStep?: number;
  nlTarget?: number;
  nlFactor?: number;
  nlUtil?: number;
  nlDisp?: number;
  nlCuts?: number;
  /** Newton iteration in the current step and its relative residual, the tolerance */
  nlNewton?: number;
  nlResidual?: number;
  nlTol?: number;
  /** total load of the increased case, kg (factor × this = load) */
  nlKg?: number;
}
/** live figures, including those of a topology optimisation */
export type RunProgressInfo = ProgressInfo & Partial<TopoProgress>;
export type ProgressFn = (stage: Stage, fraction: number, info?: RunProgressInfo) => void;

export type WarningCode = 'floatingRemoved' | 'thinWalls' | 'notConverged' | 'loadOnRemoved' | 'unmapped' | 'nuMixed';

/** share of the surface not represented by the voxels above which a warning is given */
export const UNMAPPED_WARN = 0.005;

export class AnalysisError extends Error {
  constructor(public code: 'noFixed' | 'noLoad' | 'empty' | 'fixedNotOnPart' | 'underconstrained' | 'pinNoHole' | 'noDesign') {
    super(code);
  }
}

export interface AnalysisResult {
  voxelSize: number;
  voxels: number;
  dofs: number;
  iterations: number;
  seconds: number;
  /** part mass, g */
  massG: number;
  /** allowable stress = strength × reduction, MPa */
  allowable: number;
  /** max von Mises over the evaluated nodes (singular clamp rims / point-load spots excluded), applied loads (+ self weight), MPa */
  maxStress: number;
  safetyFactor: number;
  rating: Rating;
  /** total user load that leads to failure (SF = 1), kg; null if no user load; Infinity if unbounded */
  holdsKg: number | null;
  failsUnderOwnWeight: boolean;
  weakPoint: Vec3 | null;
  maxDisplacement: number;
  warnings: WarningCode[];
  /** surface the voxel model does not represent (thin / small features): triangles and their area share; absent in older results */
  unmapped?: { triangles: Uint32Array; share: number };
  /** everything needed to re-evaluate / display / save the result */
  data: ResultData;
  /** internals, used by tests */
  fe: FEData;
}

export interface FEData {
  grid: VoxelGrid;
  level: Level;
  /** node coordinates, 3 per node */
  coords: Float64Array;
  /** displacement of combined case, 3 per node */
  u: Float64Array;
  /** nodal (averaged) stress of combined case, 6 per node */
  stress: Float64Array;
  candidate: Uint8Array;
}

let hexCache: Hex8 | null = null;
export function hexFor(nu: number): Hex8 {
  if (!hexCache || hexCache.nu !== nu) hexCache = buildHex8(nu);
  return hexCache;
}

/** Keep only face-connected voxel components that touch a fixed node. */
export function filterComponents(g: VoxelGrid, fixedGridNodes: Iterable<number>): { occ: Uint8Array; removed: number; label: Int32Array } {
  const { nx, ny, nz } = g;
  const occ = g.occ;
  const label = new Int32Array(occ.length).fill(-1);
  const stack: number[] = [];
  const compHasFixed: boolean[] = [];
  const fixedSet = new Uint8Array((nx + 1) * (ny + 1) * (nz + 1));
  for (const gn of fixedGridNodes) fixedSet[gn] = 1;
  let comp = 0;
  for (let c0 = 0; c0 < occ.length; c0++) {
    if (!occ[c0] || label[c0] >= 0) continue;
    let hasFixed = false;
    label[c0] = comp;
    stack.push(c0);
    while (stack.length) {
      const c = stack.pop()!;
      const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
      if (!hasFixed) {
        for (let a = 0; a < 8 && !hasFixed; a++)
          if (fixedSet[gridNodeIndex(g, i + (a & 1), j + ((a >> 1) & 1), k + (a >> 2))]) hasFixed = true;
      }
      const nb = [
        i > 0 ? c - 1 : -1, i < nx - 1 ? c + 1 : -1,
        j > 0 ? c - nx : -1, j < ny - 1 ? c + nx : -1,
        k > 0 ? c - nx * ny : -1, k < nz - 1 ? c + nx * ny : -1,
      ];
      for (const d of nb) {
        if (d >= 0 && occ[d] && label[d] < 0) {
          label[d] = comp;
          stack.push(d);
        }
      }
    }
    compHasFixed.push(hasFixed);
    comp++;
  }
  const out = new Uint8Array(occ.length);
  let removed = 0;
  for (let c = 0; c < occ.length; c++) {
    if (!occ[c]) continue;
    if (compHasFixed[label[c]]) out[c] = 1;
    else removed++;
  }
  return { occ: out, removed, label };
}

/** Averaged nodal stresses (6 per node) from nodal displacements. */
export function nodalStress(
  L: Level, hex: Hex8, E: number, u: Float64Array, weight?: Float64Array,
  /** per element: E relative to `E`, material index; per node: material it is evaluated with (multi-material) */
  mat?: { elE: Float64Array; elMat: Uint8Array; nodeMat: Uint8Array },
): Float64Array {
  const s = new Float64Array(L.nNodes * 6);
  const cnt = new Float64Array(L.nNodes);
  const ue = new Float64Array(24);
  const f = E / L.h;
  const S = hex.Snode;
  for (let e = 0; e < L.nEl; e++) {
    for (let a = 0; a < 8; a++) {
      const n3 = L.elNodes[e * 8 + a] * 3;
      ue[a * 3] = u[n3]; ue[a * 3 + 1] = u[n3 + 1]; ue[a * 3 + 2] = u[n3 + 2];
    }
    // elements are weighted with their fill fraction, so nearly empty boundary voxels count little
    const wq = weight ? weight[e] : 1;
    const fe = mat ? f * mat.elE[e] : f;
    for (let k = 0; k < 8; k++) {
      const n = L.elNodes[e * 8 + k];
      // at a material boundary each node averages only the elements of its own material (no smeared stress jump)
      if (mat && mat.elMat[e] !== mat.nodeMat[n]) continue;
      const base = k * 144;
      for (let r = 0; r < 6; r++) {
        let v = 0;
        const row = base + r * 24;
        for (let c = 0; c < 24; c++) v += S[row + c] * ue[c];
        s[n * 6 + r] += wq * fe * v;
      }
      cnt[n] += wq;
    }
  }
  for (let n = 0; n < L.nNodes; n++) for (let r = 0; r < 6; r++) s[n * 6 + r] /= cnt[n];
  return s;
}

/**
 * Smooth nodal stress tensors by averaging each node with its face-adjacent active neighbours
 * (`passes` times). Surface nodes are averaged only with neighbouring surface nodes (tangential
 * smoothing), so bending stresses at flat surfaces are not pulled towards the interior.
 * This removes the artificial peaks at re-entrant voxel corners of staircase surfaces.
 */
export function smoothNodal(L: Level, g: VoxelGrid, occ: Uint8Array, s: Float64Array, passes: number, nodeMat?: Uint8Array): Float64Array {
  if (passes <= 0) return s;
  const gx = g.nx + 1, gy = g.ny + 1, gz = g.nz + 1;
  const { nx, ny, nz } = g;
  const surface = new Uint8Array(L.nNodes);
  // per surface node: axis directions (bit d) along which the surface is flat-faced, i.e. the
  // node's outward normal points along that axis. Neighbours in that direction lie on the
  // opposite face of a thin wall and must not be averaged in.
  const normalAxes = new Uint8Array(L.nNodes);
  // outward normal (sum of directions to the empty cells) per node
  const nrm = new Float32Array(L.nNodes * 3);
  for (let n = 0; n < L.nNodes; n++) {
    const gn = L.nodeGrid[n];
    const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
    const nv = [0, 0, 0];
    for (let a = 0; a < 8; a++) {
      const ox = a & 1, oy = (a >> 1) & 1, oz = a >> 2;
      const ci = i - 1 + ox, cj = j - 1 + oy, ck = k - 1 + oz;
      if (ci < 0 || cj < 0 || ck < 0 || ci >= nx || cj >= ny || ck >= nz || !occ[ci + nx * (cj + ny * ck)]) {
        surface[n] = 1;
        nv[0] += ox - 0.5; nv[1] += oy - 0.5; nv[2] += oz - 0.5;
      }
    }
    const l = Math.hypot(nv[0], nv[1], nv[2]);
    if (l > 0) for (let d = 0; d < 3; d++) if (Math.abs(nv[d]) > 0.9 * l) normalAxes[n] |= 1 << d;
    nrm[n * 3] = nv[0]; nrm[n * 3 + 1] = nv[1]; nrm[n * 3 + 2] = nv[2];
  }
  let cur = s;
  for (let p = 0; p < passes; p++) {
    const out = new Float64Array(cur.length);
    for (let n = 0; n < L.nNodes; n++) {
      const gn = L.nodeGrid[n];
      const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
      let cnt = 1;
      for (let r = 0; r < 6; r++) out[n * 6 + r] = cur[n * 6 + r];
      const nb = [
        i > 0 ? gn - 1 : -1, i < gx - 1 ? gn + 1 : -1,
        j > 0 ? gn - gx : -1, j < gy - 1 ? gn + gx : -1,
        k > 0 ? gn - gx * gy : -1, k < gz - 1 ? gn + gx * gy : -1,
      ];
      for (let qi = 0; qi < 6; qi++) {
        const q = nb[qi];
        const ax = qi >> 1;
        if (q < 0 || normalAxes[n] & (1 << ax)) continue;
        const m = L.gridToNode[q];
        if (m < 0 || (surface[n] && !surface[m]) || (nodeMat && nodeMat[m] !== nodeMat[n])) continue;
        // edges of thin walls have an oblique normal: a neighbour along an axis in which the two normals point in
        // opposite directions lies on the other face of the wall (opposite bending stress), not on the same surface
        if (surface[n] && nrm[n * 3 + ax] * nrm[m * 3 + ax] < 0) continue;
        cnt++;
        for (let r = 0; r < 6; r++) out[n * 6 + r] += cur[m * 6 + r];
      }
      for (let r = 0; r < 6; r++) out[n * 6 + r] /= cnt;
    }
    cur = out;
  }
  return cur;
}

export function nodeCoords(L: Level, g: VoxelGrid): Float64Array {
  const c = new Float64Array(L.nNodes * 3);
  const gx = g.nx + 1, gy = g.ny + 1;
  for (let n = 0; n < L.nNodes; n++) {
    const gn = L.nodeGrid[n];
    const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
    c[n * 3] = g.origin[0] + i * g.h;
    c[n * 3 + 1] = g.origin[1] + j * g.h;
    c[n * 3 + 2] = g.origin[2] + k * g.h;
  }
  return c;
}

/** Interpolate nodal fields onto mesh vertices (nearest active grid nodes, inverse-distance). */
export function sampleAtPoints(
  p: ArrayLike<number>, g: VoxelGrid, L: Level, fields: { data: ArrayLike<number>; comps: number }[],
  surface?: { occ: Uint8Array; normals: ArrayLike<number> },
): Float32Array[] {
  const nv = p.length / 3;
  const outs = fields.map((f) => new Float32Array(nv * f.comps));
  const gx = g.nx + 1, gy = g.ny + 1, gz = g.nz + 1;
  const { nx, ny, nz } = g;
  // outward normal of a grid node (sum of the directions to its empty neighbour cells), zero inside
  const nodeNormal = (i: number, j: number, k: number, out: number[]) => {
    out[0] = out[1] = out[2] = 0;
    const occ = surface!.occ;
    for (let a = 0; a < 8; a++) {
      const ox = a & 1, oy = (a >> 1) & 1, oz = a >> 2;
      const ci = i - 1 + ox, cj = j - 1 + oy, ck = k - 1 + oz;
      const solid = ci >= 0 && cj >= 0 && ck >= 0 && ci < nx && cj < ny && ck < nz && occ[ci + nx * (cj + ny * ck)] === 1;
      if (!solid) { out[0] += ox - 0.5; out[1] += oy - 0.5; out[2] += oz - 0.5; }
    }
  };
  const nn = [0, 0, 0];
  const acc = fields.map((f) => new Float64Array(f.comps));
  for (let v = 0; v < nv; v++) {
    const fx = (p[v * 3] - g.origin[0]) / g.h;
    const fy = (p[v * 3 + 1] - g.origin[1]) / g.h;
    const fz = (p[v * 3 + 2] - g.origin[2]) / g.h;
    let mx = 0, my = 0, mz = 0;
    if (surface) {
      mx = surface.normals[v * 3]; my = surface.normals[v * 3 + 1]; mz = surface.normals[v * 3 + 2];
      const l = Math.hypot(mx, my, mz);
      if (l > 0) { mx /= l; my /= l; mz /= l; }
    }
    // pass 0: only surface nodes facing like the display surface (no inner nodes, never the opposite side
    // of a thin wall); pass 1 (fallback): all nodes
    let wsum = 0;
    for (let pass = surface && (mx || my || mz) ? 0 : 1; pass < 2 && wsum === 0; pass++) {
      for (const a of acc) a.fill(0);
      for (let r = 1; r <= (pass === 0 ? 2 : 3) && wsum === 0; r++) {
        const i0 = Math.floor(fx) - r + 1, j0 = Math.floor(fy) - r + 1, k0 = Math.floor(fz) - r + 1;
        for (let k = k0; k <= k0 + 2 * r - 1; k++) {
          if (k < 0 || k >= gz) continue;
          for (let j = j0; j <= j0 + 2 * r - 1; j++) {
            if (j < 0 || j >= gy) continue;
            for (let i = i0; i <= i0 + 2 * r - 1; i++) {
              if (i < 0 || i >= gx) continue;
              const n = L.gridToNode[i + gx * (j + gy * k)];
              if (n < 0) continue;
              if (pass === 0) {
                nodeNormal(i, j, k, nn);
                const l = Math.hypot(nn[0], nn[1], nn[2]);
                if (!(l > 0) || nn[0] * mx + nn[1] * my + nn[2] * mz < 0.5 * l) continue;
              }
              const d = Math.hypot(i - fx, j - fy, k - fz);
              const w = 1 / (d + 1e-3);
              wsum += w;
              for (let fi = 0; fi < fields.length; fi++) {
                const f = fields[fi];
                for (let c = 0; c < f.comps; c++) acc[fi][c] += w * f.data[n * f.comps + c];
              }
            }
          }
        }
      }
    }
    if (wsum > 0)
      fields.forEach((f, fi) => {
        for (let c = 0; c < f.comps; c++) outs[fi][v * f.comps + c] = acc[fi][c] / wsum;
      });
  }
  return outs;
}

/** Area-weighted vertex normals of an indexed triangle mesh. */
export function vertexNormals(positions: ArrayLike<number>, indices: ArrayLike<number>): Float32Array {
  const out = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const q of [a, b, c]) for (let d = 0; d < 3; d++) out[q + d] += n[d];
  }
  return out;
}

function normalize(d: Vec3): Vec3 {
  const l = Math.hypot(d[0], d[1], d[2]) || 1;
  return [d[0] / l, d[1] / l, d[2] / l];
}

type RunOptions = { pool?: MatvecPool; /** solve all right-hand sides together (default true) */ block?: boolean; /** optional profile of the non-linear and buckling solvers, ms per part (measurements) */ prof?: Record<string, number> };

export function runAnalysis(inp: AnalysisInput, progress: ProgressFn = () => {}, opts: RunOptions = {}): AnalysisResult {
  return analysisImpl(inp, progress, opts, null) as AnalysisResult;
}

/** Result of a topology optimisation (generative design): the design and figures of the full part. */
export type TopologyResult = TopoResult & {
  /** voxels and edge of the analysis grid, material volume (mm³) and mass (g) of the full part, seconds */
  voxels: number;
  voxelSize: number;
  solidVolume: number;
  massG: number;
  seconds: number;
  /** hints of the design set-up (keep-free zone over a support, symmetry, member thickness vs. resolution) */
  hints: TopoHint[];
  /** volume (mm³) and mass (g) of the whole design space (= the part unless the space is extended) */
  domainVolume: number;
  domainMassG: number;
};

export type TopoHint = 'avoidHitsBc' | 'symUnpaired' | 'symBc' | 'rMinCoarse';

/**
 * Generative design (stage 1): the same set-up as runAnalysis (voxels, supports, loads, solver), then a
 * topology optimisation for maximum stiffness with the given share of the material (see topopt.ts).
 */
export function runTopology(inp: AnalysisInput, topo: TopoOptions, progress: ProgressFn = () => {}, opts: RunOptions = {}): TopologyResult {
  return analysisImpl(inp, progress, opts, topo) as TopologyResult;
}

function analysisImpl(inp: AnalysisInput, progress: ProgressFn, opts: RunOptions, topo: TopoOptions | null): AnalysisResult | TopologyResult {
  const t0 = performance.now();
  const { mesh, material } = inp;
  const limits = inp.limits ?? DEFAULT_LIMITS;
  const tol = inp.tol ?? 1e-8;
  const warnings: WarningCode[] = [];
  const volume = Math.abs(meshVolume(mesh));
  if (!(volume > 0)) throw new AnalysisError('empty');
  const supports: SupportInput[] = [
    ...(inp.fixed?.length ? [{ triangles: inp.fixed, type: 'fixed' as const }] : []),
    ...(inp.supports ?? []).filter((s) => s.triangles.length > 0),
  ];
  if (supports.length === 0) throw new AnalysisError('noFixed');
  const activeLoads = inp.loads.filter(loadIsActive);
  if (activeLoads.length === 0 && !inp.selfWeight) throw new AnalysisError('noLoad');
  const nCases = Math.max(1, inp.caseNames?.length ?? 0, ...activeLoads.map((l) => (l.case ?? 0) + 1));

  progress('voxelize', 0);
  // generative design with an extended design space: the grid covers part and space, the space is solid
  const spaceMesh = topo?.setup ? designSpaceMesh(mesh, topo.setup) : null;
  const target = inp.targetVoxels ?? MODE_TARGET[inp.mode ?? 'fast'];
  let grid: VoxelGrid;
  let partOcc: Uint8Array;
  let h: number;
  if (spaceMesh) {
    const a = meshBBox(mesh), b = meshBBox(spaceMesh);
    const bb = { min: [0, 1, 2].map((d) => Math.min(a.min[d], b.min[d])) as Vec3, max: [0, 1, 2].map((d) => Math.max(a.max[d], b.max[d])) as Vec3 };
    const spaceVol = Math.max(volume, Math.abs(meshVolume(spaceMesh)));
    h = inp.voxelSize ?? voxelSizeForTarget(spaceVol, target, bb);
    const dims = [0, 0, 0], origin: Vec3 = [0, 0, 0];
    for (let d = 0; d < 3; d++) {
      const L = bb.max[d] - bb.min[d];
      dims[d] = Math.max(1, Math.ceil(L / h - 1e-6));
      origin[d] = bb.min[d] - (dims[d] * h - L) / 2;
    }
    grid = voxelizeIn(mesh, origin, dims, h);
    partOcc = grid.occ.slice();
    const sf = cellFractions(spaceMesh, grid);
    const fr = grid.frac!;
    for (let c = 0; c < fr.length; c++) {
      if (sf[c] > fr[c]) fr[c] = sf[c];
      grid.occ[c] = fr[c] >= 0.5 - 1e-6 ? 1 : 0;
    }
    // the wall corrections belong to the part's surface, which is now partly inside the space
    delete grid.ends;
    // supports and loads sit on the part's own surface
    grid.bcOcc = partOcc;
  } else {
    h = inp.voxelSize ?? voxelSizeForTarget(volume, target, meshBBox(mesh));
    grid = voxelize(mesh, h);
    partOcc = grid.occ.slice();
  }
  const nSolid0 = countSolid(grid);
  if (nSolid0 === 0) throw new AnalysisError('empty');

  progress('setup', 0, { voxels: nSolid0, voxelSize: h });
  if (inp.fractions === false) { delete grid.frac; delete grid.ends; }
  grid.weight = cellWeights(grid, grid.occ, inp.print ?? null).stiff;
  // a pin needs a (partial) cylindrical hole wall; on a flat face it would have no meaningful axis
  for (const sp of supports) if (sp.type === 'pin' && !cylinderFit(mesh, sp.triangles)) throw new AnalysisError('pinNoHole');
  const mapped = supports.map((sp) => mapSupport(grid, mesh, sp));
  const supportNodes = new Set<number>();
  for (const ms of mapped) for (const gn of ms.weights.keys()) supportNodes.add(gn);
  if (supportNodes.size === 0) throw new AnalysisError('fixedNotOnPart');
  const { occ, removed, label } = filterComponents(grid, supportNodes);
  if (removed > 0) warnings.push('floatingRemoved');
  const hex = hexFor(material.nu);
  const E = material.E;
  const cw = cellWeights(grid, occ, inp.print ?? null);
  // review D2.4: material per cell (0 = main material, i + 1 = parts[i]); stiffness and mass scaled per cell
  const parts = inp.parts ?? [];
  const mats = [material, ...parts.map((p) => p.material)];
  let cellMat: Uint8Array | null = null;
  if (parts.length) {
    cellMat = new Uint8Array(occ.length);
    const pf = parts.map((p) => cellFractions(p.mesh, grid));
    for (let c = 0; c < occ.length; c++) {
      if (!occ[c]) continue;
      let rest = grid.frac ? grid.frac[c] : 1;
      for (const f of pf) rest -= f[c];
      let best = 0, bv = rest;
      pf.forEach((f, i) => { if (f[c] > bv) { bv = f[c]; best = i + 1; } });
      cellMat[c] = best;
      const r = mats[best].E / E;
      cw.stiff[c] *= r;
    }
    // one element matrix for all materials (Poisson's ratio of the main material)
    if (parts.some((p) => Math.abs(p.material.nu - material.nu) > 0.06)) warnings.push('nuMixed');
  }
  const L0 = buildLevel(grid.nx, grid.ny, grid.nz, h, cw.stiff, hex.K, E, true);
  const elGeom = new Float64Array(L0.nEl), elMass = new Float64Array(L0.nEl);
  let geomSum = 0, massSum = 0;
  for (let e = 0; e < L0.nEl; e++) {
    elGeom[e] = cw.geom[L0.elCell[e]];
    elMass[e] = cw.mass[L0.elCell[e]];
  }
  let matInfo: { elE: Float64Array; elMat: Uint8Array; nodeMat: Uint8Array } | undefined;
  if (cellMat) {
    const nm = mats.length;
    const elMat = new Uint8Array(L0.nEl), elE = new Float64Array(L0.nEl);
    const share = new Float64Array(L0.nNodes * nm);
    for (let e = 0; e < L0.nEl; e++) {
      const m = cellMat[L0.elCell[e]];
      elMat[e] = m;
      elE[e] = mats[m].E / E;
      for (let a = 0; a < 8; a++) share[L0.elNodes[e * 8 + a] * nm + m] += elGeom[e];
    }
    // a node is evaluated with the material that fills most of its surroundings
    const nodeMat = new Uint8Array(L0.nNodes);
    for (let n = 0; n < L0.nNodes; n++) {
      let best = 0;
      for (let m = 1; m < nm; m++) if (share[n * nm + m] > share[n * nm + best]) best = m;
      nodeMat[n] = best;
    }
    matInfo = { elE, elMat, nodeMat };
  }
  // over all cells: with zero infill the inner cells carry nothing and are no elements
  let nKept = 0;
  for (let c = 0; c < occ.length; c++) if (occ[c]) { geomSum += cw.geom[c]; massSum += cw.mass[c]; nKept++; }
  // material volume: exact CAD volume, reduced by the infill share
  const solidVolume = geomSum > 0 ? (volume * massSum) / geomSum : volume;
  if (L0.nEl === 0) throw new AnalysisError('fixedNotOnPart');
  const penalty = new Map<number, Float64Array>();
  const constraintDirs = new Map<number, Vec3[]>(); // node -> directions, for the rank check
  // bookkeeping for the support forces: owner of each fixed DOF, penalty blocks per support
  const fixedOwner = new Int32Array(L0.nNodes * 3).fill(-1);
  const supportPenalty: Map<number, Float64Array>[] = mapped.map(() => new Map());
  const AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const addSpring = (si: number, n: number, k: number, dl: Vec3[]) => {
    let blk = penalty.get(n);
    if (!blk) penalty.set(n, (blk = new Float64Array(6)));
    let own = supportPenalty[si].get(n);
    if (!own) supportPenalty[si].set(n, (own = new Float64Array(6)));
    for (const d of dl) {
      for (const b of [blk, own]) {
        b[0] += k * d[0] * d[0]; b[1] += k * d[1] * d[1]; b[2] += k * d[2] * d[2];
        b[3] += k * d[0] * d[1]; b[4] += k * d[1] * d[2]; b[5] += k * d[2] * d[0];
      }
    }
    constraintDirs.set(n, [...(constraintDirs.get(n) ?? []), ...dl]);
  };
  mapped.forEach((ms, si) => {
    const axes = supports[si].axes ?? [true, true, true];
    const bed = supports[si].bed;
    // compliant support: bedding modulus of the counterpart over the support area (the penalty stiffness is the cap)
    let c = 0;
    if (bed && bed.E > 0) {
      let area = 0;
      for (const [gn, w] of ms.weights) if (L0.gridToNode[gn] >= 0) area += w;
      c = beddingModulus(bed.E, bed.nu, area);
    }
    for (const [gn, w] of ms.weights) {
      const n = L0.gridToNode[gn];
      if (n < 0) continue;
      const kPen = ((inp.penaltyAlpha ?? PENALTY_ALPHA) * E * w) / h;
      if (ms.type === 'fixed' && c > 0) {
        const dl = AXES.filter((_, d) => axes[d]);
        if (dl.length) addSpring(si, n, Math.min(kPen, c * w), dl);
        continue;
      }
      if (ms.type === 'fixed') {
        const dl: Vec3[] = [];
        for (let d = 0; d < 3; d++) {
          if (!axes[d]) continue;
          L0.fixed[n * 3 + d] = 1;
          if (fixedOwner[n * 3 + d] < 0) fixedOwner[n * 3 + d] = si;
          dl.push(AXES[d]);
        }
        if (dl.length) constraintDirs.set(n, [...(constraintDirs.get(n) ?? []), ...dl]);
        continue;
      }
      const dl = ms.dirs.get(gn);
      if (!dl) continue;
      addSpring(si, n, c > 0 ? Math.min(kPen, c * w) : kPen, dl);
    }
  });
  setPenalty(L0, penalty);
  // every connected component must be held against all 6 rigid body motions
  {
    const compOfNode = new Int32Array(L0.nNodes).fill(-1);
    for (let e = 0; e < L0.nEl; e++) {
      const comp = label[L0.elCell[e]];
      for (let a = 0; a < 8; a++) compOfNode[L0.elNodes[e * 8 + a]] = comp;
    }
    const coordsAll = nodeCoords(L0, grid);
    const byComp = new Map<number, { pts: Vec3[]; dirs: Vec3[][] }>();
    for (const [n, dl] of constraintDirs) {
      const comp = compOfNode[n];
      let entry = byComp.get(comp);
      if (!entry) byComp.set(comp, (entry = { pts: [], dirs: [] }));
      entry.pts.push([coordsAll[n * 3], coordsAll[n * 3 + 1], coordsAll[n * 3 + 2]]);
      entry.dirs.push(dl);
    }
    for (let n = 0; n < L0.nNodes; n++) if (!byComp.has(compOfNode[n])) throw new AnalysisError('underconstrained');
    for (const { pts, dirs } of byComp.values()) if (rigidRank(pts, dirs) < 6) throw new AnalysisError('underconstrained');
  }
  const nDof = L0.nNodes * 3;

  // User loads, one force vector per load case
  const fCases = Array.from({ length: nCases }, () => new Float64Array(nDof));
  const caseInfo: CaseInfo[] = Array.from({ length: nCases }, (_, c) => ({
    name: inp.caseNames?.[c] ?? `${c + 1}`, totalKg: 0, forceN: 0, torqueNmm: 0, hasLoad: false, compliance: 0,
  }));
  const caseDir: (Vec3 | null)[] = Array.from({ length: nCases }, () => null);
  // point and small circular loads: their singular peak is excluded from the evaluation like a clamp
  const smallLoads: { nodes: number[]; radius: number }[] = [];
  const gravityDir = normalize(inp.gravity ?? [0, 0, -1]);
  // grid nodes that carry a load (a refined box must not contain them)
  const loadNodes = new Set<number>();
  for (const ld of activeLoads) {
    const nodalF = distributeLoad(grid, mesh, ld, (gn) => L0.gridToNode[gn] >= 0, gravityDir);
    if (!nodalF) {
      warnings.push('loadOnRemoved');
      continue;
    }
    const c = ld.case ?? 0;
    const f = fCases[c];
    for (const gn of nodalF.keys()) loadNodes.add(gn);
    if (ld.center) smallLoads.push({ nodes: [...nodalF.keys()], radius: ld.radius ?? 0 });
    // a load on less than a voxel is a point load: its compliance contains the (mesh-dependent) indentation
    if (ld.center && (ld.radius ?? 0) < h) caseInfo[c].pointLoad = true;
    // load through a counterpart: the stamp decides how the force spreads over the face
    if (ld.via && (ld.kind ?? 'force') === 'force' && nodalF.size > 1) {
      const spread = stampSpread(nodalF, ld.via, ld.triangles);
      if (spread) for (const [gn, fv] of spread) nodalF.set(gn, fv);
    }
    for (const [gn, fv] of nodalF) {
      const n = L0.gridToNode[gn];
      for (let d = 0; d < 3; d++) f[n * 3 + d] += fv[d];
    }
    // stiffness F²/C is only meaningful if all forces of the case act in one direction
    if (ld.kind !== 'torque' && ld.kg > 0) {
      const dv = normalize(ld.dir ?? gravityDir);
      const prev = caseDir[c];
      if (!prev) caseDir[c] = dv;
      else if (prev[0] * dv[0] + prev[1] * dv[1] + prev[2] * dv[2] < 0.999) caseInfo[c].parallel = false;
    }
    const mag = loadMagnitude(ld);
    caseInfo[c].forceN += mag.forceN;
    caseInfo[c].torqueNmm += mag.torqueNmm;
    if (ld.kind !== 'torque') caseInfo[c].totalKg += Math.max(0, ld.kg);
  }
  /** contact forces of a stamp with the same resultant as the uniform distribution nodalF (null if singular) */
  function stampSpread(nodalF: Map<number, Vec3>, via: { E: number; nu: number; rigid?: boolean }, tris: number[]): Map<number, Vec3> | null {
    const gns = [...nodalF.keys()];
    const F: Vec3 = [0, 0, 0];
    for (const fv of nodalF.values()) for (let d = 0; d < 3; d++) F[d] += fv[d];
    const Fm = Math.hypot(F[0], F[1], F[2]);
    if (!(Fm > 0)) return null;
    // areas: the uniform distribution is proportional to them; the total from the surface weights of the face
    const { weights, normals } = surfaceNodeData(grid, mesh, tris);
    const A = gns.reduce((a, gn) => a + (weights.get(gn) ?? 0), 0);
    const area = gns.map((gn) => (Math.hypot(...nodalF.get(gn)!) / Fm) * A);
    const cap = ((inp.penaltyAlpha ?? PENALTY_ALPHA) * E) / h;
    const c = via.rigid ? cap : Math.min(cap, beddingModulus(via.E, via.nu, A));
    const gx1 = grid.nx + 1, gy1 = grid.ny + 1;
    const x = gns.map((gn): Vec3 => [
      grid.origin[0] + (gn % gx1) * h, grid.origin[1] + (Math.floor(gn / gx1) % gy1) * h, grid.origin[2] + Math.floor(gn / (gx1 * gy1)) * h,
    ]);
    const ref: Vec3 = [0, 0, 0];
    gns.forEach((_, i) => { for (let d = 0; d < 3; d++) ref[d] += (area[i] * x[i][d]) / A; });
    const out = stampForces(L0, hex.K, E, { nodes: gns.map((gn) => L0.gridToNode[gn]), area, x, k: gns.map(() => c), n: gns.map((gn) => normalize(normals.get(gn) ?? [0, 0, 1])), F, ref }, Math.max(tol, 1e-6));
    if (!out) return null;
    return new Map(gns.map((gn, i) => [gn, out[i]]));
  }

  // Self weight (mass normalised to the exact mesh volume)
  const rho = densityToTonPerMm3(material.density);
  let fG: Float64Array | null = null;
  const g = gravityDir;
  // mass distributed with the element mass weights and normalised to the material volume
  // (components that are not held are dropped, their share of the mass with them)
  let massPerWeight = 0;
  if (inp.selfWeight) {
    fG = new Float64Array(nDof);
    massPerWeight = (rho * solidVolume) / (massSum * (nSolid0 / Math.max(1, nKept))); // t
    for (let e = 0; e < L0.nEl; e++) {
      const dens = matInfo ? mats[matInfo.elMat[e]].density / material.density : 1;
      const fn = (massPerWeight * elMass[e] * dens * G_MM_S2) / 8; // N per node
      for (let a = 0; a < 8; a++) {
        const n3 = L0.elNodes[e * 8 + a] * 3;
        fG[n3] += fn * g[0];
        fG[n3 + 1] += fn * g[1];
        fG[n3 + 2] += fn * g[2];
      }
    }
  }
  const levels = buildHierarchy(L0, hex.K, E, opts.pool);
  progress('setup', 1, { voxels: L0.nEl, dofs: nDof, levels: levels.length });

  // Candidate nodes for evaluation: exclude singular spots next to clamps and load patches
  const gx = grid.nx + 1, gy = grid.ny + 1, gz = grid.nz + 1;
  const excluded = new Uint8Array(gx * gy * gz);
  // Size of the excluded zone in mm is mesh independent (2 voxels of the "fast" grid), so that
  // fast and accurate mode evaluate the same region and the singular clamp edges cannot dominate.
  const hFast = voxelSizeForTarget(volume, MODE_TARGET.fast, meshBBox(mesh));
  const R = Math.max(1, Math.floor((EXCLUDE_FAST_VOXELS * hFast) / h + 1e-9));
  const markAround = (gn: number) => {
    const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
    for (let dk = -R; dk <= R; dk++)
      for (let dj = -R; dj <= R; dj++)
        for (let di = -R; di <= R; di++) {
          const a = i + di, b = j + dj, c = k + dk;
          if (a < 0 || b < 0 || c < 0 || a >= gx || b >= gy || c >= gz) continue;
          excluded[a + gx * (b + gy * c)] = 1;
        }
  };
  // Only rigid clamps are singular (their edges). Pins, sliding supports, per-axis symmetry
  // supports and distributed loads give finite stresses: there – at holes and load patches – parts
  // typically fail, so these regions stay in the evaluation.
  // Only the rim of a clamp is singular: clamp nodes with a surface neighbour outside the clamp. The inside of
  // a large clamped face stays in the evaluation (thin back walls clamped over their full area, for example).
  const isSurfaceNode = (gn: number) => {
    const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
    for (let a = 0; a < 8; a++) {
      const ci = i - 1 + (a & 1), cj = j - 1 + ((a >> 1) & 1), ck = k - 1 + (a >> 2);
      if (ci < 0 || cj < 0 || ck < 0 || ci >= grid.nx || cj >= grid.ny || ck >= grid.nz || !occ[ci + grid.nx * (cj + grid.ny * ck)]) return true;
    }
    return false;
  };
  const clampNodes = new Set<number>();
  mapped.forEach((ms, si) => {
    // also with a compliant (bedded) clamp: the rim stays a bonded corner whose peak grows with refinement
    if (ms.type !== 'fixed' || (supports[si].axes ?? [true, true, true]).filter(Boolean).length < 2) return;
    const own = new Set<number>();
    for (const gn of ms.weights.keys()) if (L0.gridToNode[gn] >= 0) own.add(gn);
    for (const gn of own) {
      const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
      let rim = false;
      for (let d = 0; d < 6 && !rim; d++) {
        const a = i + (d === 0 ? -1 : d === 1 ? 1 : 0), b = j + (d === 2 ? -1 : d === 3 ? 1 : 0), c = k + (d === 4 ? -1 : d === 5 ? 1 : 0);
        if (a < 0 || b < 0 || c < 0 || a >= gx || b >= gy || c >= gz) continue;
        const nb = a + gx * (b + gy * c);
        if (L0.gridToNode[nb] >= 0 && !own.has(nb) && isSurfaceNode(nb)) rim = true;
      }
      if (rim) clampNodes.add(gn);
    }
  });
  for (const ld of smallLoads) if (ld.radius < EXCLUDE_FAST_VOXELS * hFast) for (const gn of ld.nodes) clampNodes.add(gn);
  for (const gn of clampNodes) markAround(gn);
  const candidate = new Uint8Array(L0.nNodes);
  let nCand = 0;
  for (let n = 0; n < L0.nNodes; n++) if (!excluded[L0.nodeGrid[n]]) { candidate[n] = 1; nCand++; }
  if (nCand === 0) candidate.fill(1);

  if (topo) {
    // supports and loads stay solid
    const keep = new Uint8Array(L0.nNodes);
    for (let i = 0; i < nDof; i++) if (L0.fixed[i]) keep[(i / 3) | 0] = 1;
    for (const nn of L0.penNode) keep[nn] = 1;
    const forces = fCases.filter((f) => f.some((v) => v !== 0));
    if (!forces.length) throw new AnalysisError('noLoad');
    for (const f of forces) for (let i = 0; i < nDof; i++) if (f[i] !== 0) keep[(i / 3) | 0] = 1;
    const setup = topo.setup;
    const hints: TopoHint[] = [];
    const tgrid = { nx: grid.nx, ny: grid.ny, nz: grid.nz, h, origin: grid.origin };
    let tags: Uint8Array | undefined;
    let symmetry: Int32Array[] | undefined;
    if (setup) {
      const tr = computeTags({ grid: tgrid, elCell: L0.elCell, elNodes: L0.elNodes, keepNodes: keep, partOcc, part: mesh }, setup);
      if (tr.hints.includes('noDesign')) throw new AnalysisError('noDesign');
      if (tr.hints.includes('avoidHitsBc')) hints.push('avoidHitsBc');
      tags = tr.tags;
      if (setup.symmetry.some(Boolean)) {
        const mg = mirrorGroups(tgrid, L0.elCell, tags, setup.symmetry);
        symmetry = mg.groups;
        if (mg.unpaired > 0) hints.push('symUnpaired');
        if (!bcSymmetric(tgrid, L0.nodeGrid, keep, L0.elCell, setup.symmetry)) hints.push('symBc');
      }
    }
    // weights of the loaded cases (forces holds only those)
    const loadedCases = fCases.map((_, c) => c).filter((c) => fCases[c].some((v) => v !== 0));
    const weights = loadedCases.map((c) => setup?.weights[c] ?? topo.weights?.[c] ?? 1);
    const rMin = setup?.rMin ?? topo.rMin ?? Math.max(3 * h, 1.5);
    if (rMin < 2 * h) hints.push('rMinCoarse');
    progress('topo', 0);
    // mode B: stress limit from the material (same criterion and allowable stress as the strength check)
    const stress = topo.mode === 'light'
      ? { S: hex.Scenter, E, h, elE: matInfo?.elE, allow: allowableStress(material), ratio: compressionRatio(material) }
      : undefined;
    // stresses count everywhere the strength check looks (keep zones included), not at singular clamp rims
    let stressMask: Uint8Array | undefined;
    if (stress) {
      stressMask = new Uint8Array(L0.nEl);
      for (let e = 0; e < L0.nEl; e++) {
        let ok = 1;
        for (let a = 0; a < 8 && ok; a++) if (!candidate[L0.elNodes[e * 8 + a]]) ok = 0;
        stressMask[e] = ok;
      }
    }
    const res = optimizeTopology(
      { levels, grid: tgrid, forces, elVol: elGeom, keepNodes: keep, tags, symmetry, stress, stressMask },
      { ...topo, volume: setup?.volume ?? topo.volume, rMin, weights }, (p) => progress('topo', p.topoIt / p.topoMax, p),
    );
    opts.pool?.release();
    // material volume of the design space (without keep-free elements); the part's own volume otherwise
    let dom = 0;
    for (let e = 0; e < L0.nEl; e++) if (!tags || tags[e] !== 3) dom += elGeom[e];
    const domainVolume = spaceMesh ? dom * h * h * h : solidVolume;
    return {
      ...res, voxels: L0.nEl, voxelSize: h, solidVolume, massG: rho * solidVolume * 1e6,
      domainVolume, domainMassG: rho * domainVolume * 1e6, hints,
      seconds: (performance.now() - t0) / 1000,
    };
  }

  const logTol = Math.log(tol);
  let iterations = 0;
  const solve = (f: Float64Array, stage: Stage) => {
    const r = solvePCG(levels, f, {
      tol,
      onIteration: (it, rel) => progress(stage, Math.min(1, Math.log(Math.max(rel, tol)) / logTol), { cgIt: it, residual: rel }),
    });
    iterations += r.iterations;
    if (!r.converged) warnings.push('notConverged');
    return r.u;
  };
  const loaded = fCases.map((f, c) => {
    let any = false;
    for (let i = 0; i < nDof; i++) if (f[i] !== 0) { any = true; break; }
    caseInfo[c].hasLoad = any;
    return any;
  });
  const rhs: Float64Array[] = [...fCases.filter((_, c) => loaded[c]), ...(fG ? [fG] : [])];
  let sol: Float64Array[];
  // review D1.4: one block PCG for all load cases and the self weight (shared search space, ~20–30 % faster)
  if (opts.block !== false && rhs.length > 1) {
    const rs = solveBlockPCG(levels, rhs, {
      tol,
      onIteration: (it, rel) => progress('solveLoad', Math.min(1, Math.log(Math.max(rel, tol)) / logTol), { cgIt: it, residual: rel }),
    });
    iterations += Math.max(...rs.map((r) => r.iterations));
    if (rs.some((r) => !r.converged)) warnings.push('notConverged');
    sol = rs.map((r) => r.u);
  } else sol = rhs.map((f, i) => solve(f, fG && i === rhs.length - 1 ? 'solveWeight' : 'solveLoad'));
  let next = 0;
  const uCases: (Float64Array | null)[] = fCases.map((f, c) => {
    if (!loaded[c]) return null;
    const u = sol[next++];
    let C = 0;
    for (let i = 0; i < nDof; i++) C += f[i] * u[i];
    caseInfo[c].compliance = C;
    return u;
  });
  const uG = fG ? sol[next] : null;

  // Force of the part on each support: fixed DOFs f − K_el u − S u, penalty supports S_s u
  const reactionOf = (f: Float64Array, uu: Float64Array): Vec3[] => {
    const R: Vec3[] = supports.map(() => [0, 0, 0]);
    const y = new Float64Array(nDof);
    elasticForce(L0, uu, y);
    for (const [n, blk] of penalty) {
      const ux = uu[n * 3], uy = uu[n * 3 + 1], uz = uu[n * 3 + 2];
      y[n * 3] += blk[0] * ux + blk[3] * uy + blk[5] * uz;
      y[n * 3 + 1] += blk[3] * ux + blk[1] * uy + blk[4] * uz;
      y[n * 3 + 2] += blk[5] * ux + blk[4] * uy + blk[2] * uz;
    }
    for (let i = 0; i < nDof; i++) if (fixedOwner[i] >= 0) R[fixedOwner[i]][i % 3] += f[i] - y[i];
    supportPenalty.forEach((m, si) => {
      for (const [n, b] of m) {
        const ux = uu[n * 3], uy = uu[n * 3 + 1], uz = uu[n * 3 + 2];
        R[si][0] += b[0] * ux + b[3] * uy + b[5] * uz;
        R[si][1] += b[3] * ux + b[1] * uy + b[4] * uz;
        R[si][2] += b[5] * ux + b[4] * uy + b[2] * uz;
      }
    });
    return R;
  };
  const zero3 = (): Vec3[] => supports.map(() => [0, 0, 0]);
  const RG = fG && uG ? reactionOf(fG, uG) : zero3();
  const RL = uCases.map((u, c) => (u ? reactionOf(fCases[c], u) : zero3()));
  const reactions = supports.map((_, si) => ({ G: RG[si], L: RL.map((r) => r[si]) }));

  progress('post', 0);
  const passes = inp.smoothPasses ?? SMOOTH_PASSES;
  const stressOf = (uu: Float64Array) => {
    const sn = smoothNodal(L0, grid, occ, nodalStress(L0, hex, E, uu, elGeom, matInfo), passes, matInfo?.nodeMat);
    extrapolateToSurface(L0, grid, occ, sn);
    return sn;
  };
  const sCases = uCases.map((u) => (u ? stressOf(u) : null));
  const sG = uG ? stressOf(uG) : null;
  // combined field of case 1 (+ self weight), used by the tests
  const u = new Float64Array(nDof);
  if (uCases[0]) for (let i = 0; i < nDof; i++) u[i] += uCases[0][i];
  if (uG) for (let i = 0; i < nDof; i++) u[i] += uG[i];
  const s = new Float64Array(L0.nNodes * 6);
  if (sCases[0]) for (let i = 0; i < s.length; i++) s[i] += sCases[0][i];
  if (sG) for (let i = 0; i < s.length; i++) s[i] += sG[i];


  const coords = nodeCoords(L0, grid);
  const f32 = (a: Float64Array | null, len: number) => (a ? Float32Array.from(a) : new Float32Array(len));
  const nodeSG = f32(sG, L0.nNodes * 6), nodeUG = f32(uG, nDof);
  const nodeCases: CaseFields[] = uCases.map((uc, c) => ({ sL: f32(sCases[c], L0.nNodes * 6), uL: f32(uc, nDof) }));
  const dispSpacing = Math.max((inp.display?.spacing ?? 1.5) * h, 1e-9);
  const disp = subdivideForDisplay(mesh, dispSpacing, inp.display?.maxTriangles);
  const dispNormals = vertexNormals(disp.positions, disp.indices);
  const sampled = sampleAtPoints(disp.positions, grid, L0, [
    { data: nodeSG, comps: 6 },
    { data: nodeUG, comps: 3 },
    ...nodeCases.flatMap((c) => [{ data: c.sL, comps: 6 }, { data: c.uL, comps: 3 }]),
  ], { occ, normals: dispNormals });
  const dispCases: CaseFields[] = nodeCases.map((_, c) => ({ sL: sampled[2 + 2 * c], uL: sampled[3 + 2 * c] }));
  // Thin-wall heuristic: share of voxels with fewer than 2 solid voxels in some axis direction
  let thin = 0;
  const { nx, ny } = grid;
  for (let e = 0; e < L0.nEl; e++) {
    const c = L0.elCell[e];
    const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
    const sol = (a: number, b: number, cc: number) =>
      a >= 0 && b >= 0 && cc >= 0 && a < nx && b < ny && cc < grid.nz && occ[a + nx * (b + ny * cc)] === 1;
    if ((!sol(i - 1, j, k) && !sol(i + 1, j, k)) || (!sol(i, j - 1, k) && !sol(i, j + 1, k)) || (!sol(i, j, k - 1) && !sol(i, j, k + 1)))
      thin++;
  }
  if (thin > 0.05 * L0.nEl) warnings.push('thinWalls');
  // geometry fidelity: surface that no voxel face represents
  const um = unmappedTriangles({ ...grid, occ }, mesh);
  if (um.share > UNMAPPED_WARN) warnings.push('unmapped');

  // material of each display point: the solid cells around it vote (surface points lie on cell faces)
  let dispPart: Uint8Array | undefined;
  if (cellMat) {
    const P = disp.positions, np = P.length / 3;
    dispPart = new Uint8Array(np);
    const votes = new Float64Array(mats.length);
    for (let v = 0; v < np; v++) {
      votes.fill(0);
      for (let a = 0; a < 8; a++) {
        const ix = Math.floor((P[v * 3] - grid.origin[0]) / h + ((a & 1) ? 0.25 : -0.25));
        const iy = Math.floor((P[v * 3 + 1] - grid.origin[1]) / h + (((a >> 1) & 1) ? 0.25 : -0.25));
        const iz = Math.floor((P[v * 3 + 2] - grid.origin[2]) / h + ((a >> 2) ? 0.25 : -0.25));
        if (ix < 0 || iy < 0 || iz < 0 || ix >= grid.nx || iy >= grid.ny || iz >= grid.nz) continue;
        const c = ix + grid.nx * (iy + grid.ny * iz);
        if (occ[c]) votes[cellMat[c]] += 1;
      }
      let best = 0;
      for (let m = 1; m < mats.length; m++) if (votes[m] > votes[best]) best = m;
      dispPart[v] = best;
    }
  }
  const data: ResultData = {
    version: RESULT_VERSION,
    base: {
      E, nu: material.nu, density: material.density, selfWeight: !!uG,
      volume, solidVolume, voxelSize: h, voxels: L0.nEl, dofs: nDof, iterations,
      seconds: (performance.now() - t0) / 1000, warnings: [...new Set(warnings)], cases: caseInfo,
      ...(parts.length ? { parts: parts.map((p) => ({ name: p.name, material: p.material, volume: Math.abs(meshVolume(p.mesh)) })) } : {}),
    },
    grid: { nx: grid.nx, ny: grid.ny, nz: grid.nz, h, origin: grid.origin, occ },
    nodes: { grid: L0.nodeGrid, candidate, sG: nodeSG, uG: nodeUG, cases: nodeCases, ...(matInfo ? { part: matInfo.nodeMat } : {}) },
    display: {
      positions: disp.positions, indices: disp.indices, sG: sampled[0], uG: sampled[1], cases: dispCases,
      ...(dispPart ? { part: dispPart } : {}),
    },
    reactions,
  };
  if (inp.buckling) bucklingAnalysis();
  if (inp.nonlinear && (inp.nonlinear.plastic || inp.nonlinear.geometric)) nonlinearAnalysis(inp.nonlinear);
  opts.pool?.release();
  if (inp.refine) refineWeakPoint();
  const ev = evaluateScenario(data, { material, limits, caseIndex: 0, factor: 1 });
  progress('post', 1);

  /** critical load factor and mode of every loaded case (see buckling.ts); self weight is not part of K_σ */
  function bucklingAnalysis() {
    const t1 = performance.now();
    const loadedCases = uCases.filter(Boolean).length;
    let done = 0;
    const cases = uCases.map((uc) => {
      if (!uc) return null;
      progress('buckling', done / loadedCases, { bkCase: ++done, bkCases: loadedCases });
      const r = runBuckling({ levels, hex, E, elE: matInfo?.elE ?? null, elGeom, u: uc, prof: opts.prof, pool: opts.pool });
      if (opts.prof) opts.prof.bucklingIterations = (opts.prof.bucklingIterations ?? 0) + r.iterations;
      if (!r.mode || !Number.isFinite(r.factor)) return { factor: null, point: null, nodes: new Float32Array(0), display: new Float32Array(0) };
      const nodes = Float32Array.from(r.mode);
      let best = -1, bm = 0;
      for (let n = 0; n < L0.nNodes; n++) {
        const a = Math.hypot(nodes[n * 3], nodes[n * 3 + 1], nodes[n * 3 + 2]);
        if (a > bm) { bm = a; best = n; }
      }
      const display = sampleAtPoints(disp.positions, grid, L0, [{ data: nodes, comps: 3 }], { occ, normals: dispNormals })[0];
      const point: Vec3 | null = best >= 0 ? [coords[best * 3], coords[best * 3 + 1], coords[best * 3 + 2]] : null;
      return { factor: r.factor, point, nodes, display };
    });
    data.buckling = { cases, seconds: (performance.now() - t1) / 1000 };
    data.base.seconds = (performance.now() - t0) / 1000;
  }

  /** load stepping of one case up to failure (see nonlinear.ts) */
  function nonlinearAnalysis(nl: NonlinearOptions) {
    const ci = Math.min(Math.max(0, nl.caseIndex ?? 0), nCases - 1);
    if (!loaded[ci]) return;
    const t1 = performance.now();
    const b = inp.printDir ?? null;
    const nlMats: NLMaterial[] = mats.map((m, i) => ({
      E: m.E, curve: flowCurve(m), strength: m.strength,
      layer: b && (i === 0 || printable(m)) ? m.strength * (m.layer ?? DEFAULT_LAYER_FACTOR) : null,
    }));
    // linear load factors at first yield and at failure (characteristic strength, no reduction): step size and limit
    const charMat = (k: 'yield' | 'strength'): Material => ({
      ...material, reduction: 1, strength: k === 'yield' ? flowCurve(material).yield : material.strength,
    });
    const lin = (k: 'yield' | 'strength') =>
      evaluateScenario(data, { material: charMat(k), limits, caseIndex: ci, factor: 1, printDir: b }).holdsFactor ?? Infinity;
    const lamY = lin('yield'), lamS = lin('strength');
    if (!(lamS > 0) || !Number.isFinite(lamS)) return;
    const first = nl.plastic ? 0.7 * (Number.isFinite(lamY) && lamY > 0 ? lamY : lamS) : 0.5 * lamS;
    const post = (sIn: Float64Array) => {
      const sn = smoothNodal(L0, grid, occ, sIn, passes, matInfo?.nodeMat);
      extrapolateToSurface(L0, grid, occ, sn);
      return sn;
    };
    const NL_TOL = 5e-4;
    let nlFrac = 0;
    const r = runNonlinear({
      levels, hex, nu: material.nu, mats: nlMats, elMat: matInfo?.elMat ?? null, elE: matInfo?.elE ?? null, elGeom,
      nodeMat: matInfo?.nodeMat, E, fG, fL: fCases[ci], plastic: nl.plastic, geometric: nl.geometric, candidate,
      printDir: b, firstFactor: Math.min(first, nl.upTo ?? Infinity), maxFactor: nl.upTo ?? (nl.plastic ? 25 : 10) * lamS, postNodal: post, tol: NL_TOL, prof: opts.prof, pool: opts.pool,
      // review P4b: in fast mode the failure load is bracketed to 5 % (accurate: 2 %), shown as an interval
      bracket: inp.mode === 'fast' ? 0.05 : undefined,
      progress: (f, step, last, cuts) => progress('nonlinear', nlFrac = Math.min(0.99, f / Math.max(lamS * (nl.plastic ? 3 : 1.5), 1e-12)), {
        nlStep: step + 1, nlTarget: f, nlFactor: last?.factor, nlUtil: last?.util, nlDisp: last?.disp, nlCuts: cuts, nlKg: caseInfo[ci].totalKg,
        nlNewton: 0, nlTol: NL_TOL,
      }),
      onNewton: (it, rel) => progress('nonlinear', nlFrac, { nlNewton: it, nlResidual: rel }),
    });
    if (opts.prof) opts.prof.cuts = r.cuts;
    const steps = r.steps.map((st) => {
      const out = sampleAtPoints(disp.positions, grid, L0, [
        { data: st.s, comps: 6 }, { data: st.u, comps: 3 }, { data: st.peeq, comps: 1 },
      ], { occ, normals: dispNormals });
      return { factor: st.factor, nodes: { s: st.s, u: st.u, peeq: st.peeq }, display: { s: out[0], u: out[1], peeq: out[2] } };
    });
    const fn = r.failNode;
    data.nonlinear = {
      caseIndex: ci, plastic: nl.plastic, geometric: nl.geometric,
      failFactor: r.failFactor, failure: r.failure,
      failPoint: fn >= 0 ? [coords[fn * 3], coords[fn * 3 + 1], coords[fn * 3 + 2]] : null,
      linearFactor: lamS,
      curve: r.curve, steps, iterations: r.iterations, cgIterations: r.cgIterations, seconds: (performance.now() - t1) / 1000,
      bracket: r.bracket,
      flow: nlMats.map((m) => m.curve),
      material: { id: material.id, E: material.E, strength: material.strength, density: material.density, elongation: material.elongation, compression: compressionRatio(material) },
      printDir: b,
    };
    data.base.seconds = (performance.now() - t0) / 1000;
  }

  /** review D2.1: submodel around the weak point of the envelope; its inner box replaces the coarse nodes there */
  function refineWeakPoint() {
    const coarse = evaluateScenario(data, { material, limits, caseIndex: 'envelope', factor: 1, printDir: inp.printDir ?? null });
    if (!coarse.weakPoint) return;
    const t1 = performance.now();
    // positions of all support and load nodes
    const blockedGn = new Set<number>(loadNodes);
    for (const ms of mapped) for (const gn of ms.weights.keys()) blockedGn.add(gn);
    const blocked = new Float64Array(blockedGn.size * 3);
    let bi = 0;
    for (const gn of blockedGn) {
      blocked[bi++] = grid.origin[0] + (gn % gx) * h;
      blocked[bi++] = grid.origin[1] + (Math.floor(gn / gx) % gy) * h;
      blocked[bi++] = grid.origin[2] + Math.floor(gn / (gx * gy)) * h;
    }
    const loadedIdx = uCases.map((uc, c) => (uc ? c : -1)).filter((c) => c >= 0);
    const fields: Float64Array[] = [...(uG ? [uG] : []), ...loadedIdx.map((c) => uCases[c]!)];
    const bodyForce: (Vec3 | null)[] = [...(uG ? [[g[0] * G_MM_S2, g[1] * G_MM_S2, g[2] * G_MM_S2] as Vec3] : []), ...loadedIdx.map(() => null)];
    const sm = runSubmodel({
      mesh, grid, occ, L0, fields, bodyForce, massPerWeight, material, parts: parts.map((q) => ({ mesh: q.mesh, material: q.material })),
      print: inp.print ?? null, centre: coarse.weakPoint, blocked, smoothPasses: passes, tol, fractions: inp.fractions !== false,
    });
    if ('skipped' in sm) {
      data.base.refine = { skipped: sm.skipped };
      return;
    }
    const nn = sm.L.nNodes;
    // evaluation candidates: inner box, and not where the coarse model excludes (singular spots)
    const cand = new Uint8Array(nn);
    for (let q = 0; q < nn; q++) {
      if (!sm.inner[q]) continue;
      const i = Math.round((sm.coords[q * 3] - grid.origin[0]) / h), j = Math.round((sm.coords[q * 3 + 1] - grid.origin[1]) / h);
      const k = Math.round((sm.coords[q * 3 + 2] - grid.origin[2]) / h);
      cand[q] = excluded[i + gx * (j + gy * k)] ? 0 : 1;
    }
    const field = (r: number | null, comps: number, which: 's' | 'u') =>
      r === null ? new Float32Array(nn * comps) : Float32Array.from(which === 's' ? sm.s[r] : sm.u[r]);
    const gIdx = uG ? 0 : null;
    const caseIdx = (c: number) => { const k = loadedIdx.indexOf(c); return k < 0 ? null : (uG ? 1 : 0) + k; };
    const rn = {
      pos: sm.coords, candidate: cand, sG: field(gIdx, 6, 's'), uG: field(gIdx, 3, 'u'),
      cases: nodeCases.map((_, c) => ({ sL: field(caseIdx(c), 6, 's'), uL: field(caseIdx(c), 3, 'u') })),
      ...(sm.part ? { part: sm.part } : {}),
    };
    // display points inside the box take the values of the submodel
    const P = disp.positions;
    const inside: number[] = [];
    for (let v = 0; v < P.length / 3; v++)
      if ([0, 1, 2].every((d) => P[v * 3 + d] >= sm.lo[d] && P[v * 3 + d] <= sm.hi[d])) inside.push(v);
    if (inside.length) {
      const pos = new Float32Array(inside.length * 3), nrm = new Float32Array(inside.length * 3);
      const allN = vertexNormals(disp.positions, disp.indices);
      inside.forEach((v, i) => { for (let d = 0; d < 3; d++) { pos[i * 3 + d] = P[v * 3 + d]; nrm[i * 3 + d] = allN[v * 3 + d]; } });
      const src = [{ data: rn.sG, comps: 6 }, { data: rn.uG, comps: 3 }, ...rn.cases.flatMap((c) => [{ data: c.sL, comps: 6 }, { data: c.uL, comps: 3 }])];
      const out = sampleSubmodel(sm, pos, nrm, src);
      // the peak of a notch can be narrower than the spacing of the display points: each point shows the most
      // loaded surface node of its own patch (facing the same way) where that one is higher than the interpolation
      const pick = peakNodes(sm, pos, nrm, 0.6 * dispSpacing, rn, out);
      const nc = rn.cases.length;
      const dG = data.display.sG;
      inside.forEach((v, i) => {
        // self weight alone: the most loaded node of the patch, else the interpolation
        const qG = pick[0][i];
        for (let c = 0; c < 6; c++) dG[v * 6 + c] = qG >= 0 ? rn.sG[qG * 6 + c] : out[0][i * 6 + c];
        for (let c = 0; c < 3; c++) data.display.uG[v * 3 + c] = out[1][i * 3 + c];
        // each case: the node that is most loaded in that case (self weight included); its case stress is stored
        // relative to the self weight shown at this point, so that their sum is the node's total
        for (let k = 0; k < nc; k++) {
          const q = pick[1 + k][i];
          const sL = data.display.cases[k].sL, uL = data.display.cases[k].uL;
          for (let c = 0; c < 6; c++)
            sL[v * 6 + c] = q >= 0 ? rn.sG[q * 6 + c] + rn.cases[k].sL[q * 6 + c] - dG[v * 6 + c] : out[2 + 2 * k][i * 6 + c];
          for (let c = 0; c < 3; c++) uL[v * 3 + c] = out[3 + 2 * k][i * 3 + c];
        }
      });
    }
    data.refine = { lo: sm.lo, hi: sm.hi, h: sm.h, nodes: rn };
    data.base.refine = { voxels: sm.L.nEl, iterations: sm.iterations, seconds: (performance.now() - t1) / 1000 };
    data.base.seconds = (performance.now() - t0) / 1000;
  }
  return {
    voxelSize: h,
    voxels: L0.nEl,
    dofs: nDof,
    iterations,
    seconds: data.base.seconds,
    massG: ev.massG,
    allowable: ev.allowable,
    maxStress: ev.maxStress,
    safetyFactor: ev.safetyFactor,
    rating: ev.rating,
    holdsKg: ev.holdsKg,
    failsUnderOwnWeight: ev.failsUnderOwnWeight,
    weakPoint: ev.weakPoint,
    maxDisplacement: ev.maxDisplacement,
    warnings: data.base.warnings as WarningCode[],
    unmapped: { triangles: Uint32Array.from(um.triangles), share: um.share },
    data,
    fe: { grid, level: L0, coords, u, stress: s, candidate },
  };
}

/**
 * For display points inside the submodel: per field group (self weight alone, then each case with self weight) the
 * surface node within `radius` (facing like the point) with the highest von Mises stress, if that is higher than the
 * interpolated value; else -1. The peak of a notch can be narrower than the spacing of the display points.
 */
function peakNodes(
  sm: { grid: VoxelGrid; occ: Uint8Array; L: Level },
  pos: Float32Array, nrm: Float32Array, radius: number,
  rn: { pos: Float32Array; candidate: Uint8Array; sG: Float32Array; cases: CaseFields[] },
  sampled: Float32Array[],
): Int32Array[] {
  const { grid: g, occ, L } = sm;
  const { nx, ny, nz } = g;
  const gx = nx + 1, gy = ny + 1;
  const s = new Float64Array(6);
  const vm = (a: ArrayLike<number>, b: ArrayLike<number> | null, i: number) => {
    for (let k = 0; k < 6; k++) s[k] = a[i * 6 + k] + (b ? b[i * 6 + k] : 0);
    return vonMises6(s);
  };
  const groups = 1 + rn.cases.length;
  // surface candidate nodes with their outward direction and their value per group
  const nodes: { q: number; n: Vec3; v: Float64Array }[] = [];
  for (let q = 0; q < L.nNodes; q++) {
    if (!rn.candidate[q]) continue;
    const gn = L.nodeGrid[q];
    const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
    const n: Vec3 = [0, 0, 0];
    for (let a = 0; a < 8; a++) {
      const ox = a & 1, oy = (a >> 1) & 1, oz = a >> 2;
      const ci = i - 1 + ox, cj = j - 1 + oy, ck = k - 1 + oz;
      if (ci >= 0 && cj >= 0 && ck >= 0 && ci < nx && cj < ny && ck < nz && occ[ci + nx * (cj + ny * ck)]) continue;
      n[0] += ox - 0.5; n[1] += oy - 0.5; n[2] += oz - 0.5;
    }
    if (n[0] === 0 && n[1] === 0 && n[2] === 0) continue;
    const v = new Float64Array(groups);
    v[0] = vm(rn.sG, null, q);
    rn.cases.forEach((c, k) => { v[1 + k] = vm(rn.sG, c.sL, q); });
    nodes.push({ q, n, v });
  }
  const nv = pos.length / 3;
  const out = Array.from({ length: groups }, () => new Int32Array(nv).fill(-1));
  const r2 = radius * radius;
  const best = new Float64Array(groups);
  for (let v = 0; v < nv; v++) {
    const px = pos[v * 3], py = pos[v * 3 + 1], pz = pos[v * 3 + 2];
    const mx = nrm[v * 3], my = nrm[v * 3 + 1], mz = nrm[v * 3 + 2];
    best[0] = vm(sampled[0], null, v);
    for (let k = 1; k < groups; k++) best[k] = vm(sampled[0], sampled[2 + 2 * (k - 1)], v);
    for (const { q, n, v: val } of nodes) {
      let higher = false;
      for (let k = 0; k < groups && !higher; k++) higher = val[k] > best[k];
      if (!higher) continue;
      const dx = rn.pos[q * 3] - px, dy = rn.pos[q * 3 + 1] - py, dz = rn.pos[q * 3 + 2] - pz;
      if (dx * dx + dy * dy + dz * dz > r2) continue;
      if (n[0] * mx + n[1] * my + n[2] * mz <= 0) continue;
      for (let k = 0; k < groups; k++) if (val[k] > best[k]) { best[k] = val[k]; out[k][v] = q; }
    }
  }
  return out;
}
