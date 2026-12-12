/**
 * Topology optimisation (generative design v2, mode A "as stiff as possible"): minimum weighted compliance for a
 * given share of the material. Method, formulas and sources: docs/generative-design.md.
 *
 * - One design variable x_e ∈ [0, 1] per voxel element of the analysis grid. Element tags: 1 design, 2 keep
 *   (solid), 3 keep free (void); only tag 1 is optimised.
 * - Density pipeline (gd/pipeline.ts): x → Gaussian density filter → Heaviside projection (β = 1 → 16) → tags →
 *   ρ̄. Each stage has its own chain rule.
 * - SIMP: E(ρ̄) = E·(Emin + (1 − Emin)·ρ̄³), Emin = 1e-6; isotropic (print direction and layer adhesion only enter
 *   the check of the result).
 * - Objective Σ_k w_k c_k / c_k⁰ over the load cases (c_k = f_kᵀu_k, c_k⁰ at the start design), constraint
 *   V(ρ̄) ≤ V_f · V_domain. Update by MMA (gd/mma.ts); optimality criteria as a fallback.
 * - Solver: the multigrid PCG of the analysis; the coarse levels get the averaged element weights
 *   (reweightHierarchy), every solve starts from the previous displacement, and the tolerance follows β
 *   (1e-3 for β ≤ 2, 1e-4 for β ≤ 8, 1e-6 at β = 16 and for the final design).
 *
 * Mode B "as light as possible" (gd/stress.ts): minimum V(ρ̄)/V_domain subject to c_n·PN(g) ≤ 1/SF_target, PN the
 * p-norm (P = 8) of the relaxed failure index of every design voxel and load case, c_n = max g / PN adapted every
 * iteration (damped, Le et al. 2010); one adjoint solve per load case and iteration. Start x = 0.5.
 *
 * The self weight is not part of the objective (it would depend on the design); the result is checked by the
 * normal analysis.
 */
import { reweightHierarchy, solvePCG, type Level } from './fem';
import type { Vec3 } from './mesh';
import { MMA } from './gd/mma';
import { stressPNorm, type StressSpec } from './gd/stress';
import { symmetrize, type DesignSetup } from './gd/setup';
import { isoSurface, taubin } from './gd/geometry';
import { Chain, ConeFilter, FixTags, GaussFilter, Heaviside, TAG_DESIGN, TAG_KEEP, TAG_VOID, type Stage } from './gd/pipeline';

export interface TopoOptions {
  /** objective: 'stiff' = mode A (maximum stiffness for a share of the material), 'light' = mode B (least
   * material that keeps the stresses below the allowable stress / sfTarget) */
  mode?: 'stiff' | 'light';
  /** mode B: target safety factor against the allowable stress (default 2) */
  sfTarget?: number;
  /** share of the material of the domain that stays (0.05 … 0.95) */
  volume: number;
  /** smallest member thickness in mm: Gaussian filter σ = rMin / 2 (default max(3·h, 1.5 mm)) */
  rMin?: number;
  /** maximum number of design iterations (default 300) */
  maxIter?: number;
  /** SIMP penalty (default 3) */
  penal?: number;
  /** weights of the load cases (default 1 each) */
  weights?: number[];
  /** update rule (default 'mma'; 'oc' = optimality criteria, fallback) */
  optimizer?: 'mma' | 'oc';
  /** design set-up (gd/setup.ts): design space, keep and keep-free zones, symmetry, weights; used by runTopology */
  setup?: DesignSetup;
  /** density filter (default 'gauss'; 'cone' = linear hat of radius rMin as in top3d) */
  filter?: 'gauss' | 'cone';
  /** Heaviside projection with continuation of β (default true) */
  projection?: boolean;
  /** stiffness of void relative to solid (default EMIN = 1e-6; for measurements) */
  eMin?: number;
  /** MMA move limit (default 0.2 in mode A, 0.05 in mode B: the stress constraint is strongly non-linear) */
  move?: number;
}

export interface TopoProgress {
  topoIt: number;
  topoMax: number;
  /** compliance relative to the full part (1 = as stiff as the full part, 2 = half as stiff) */
  topoC: number;
  /** share of the material (physical densities) */
  topoVol: number;
  /** largest change of a design variable in the last iteration */
  topoChange: number;
  /** sharpness of the projection */
  topoBeta?: number;
  /** mode B: safety factor of the current design from the largest failure index (1 / max g) */
  topoSF?: number;
  /** mean density along z (nx × ny), y (nx × nz) and x (ny × nz), for a live picture */
  topoProj?: { nx: number; ny: number; nz: number; xy: Float32Array; xz: Float32Array; yz: Float32Array };
}

export interface TopoResult {
  grid: { nx: number; ny: number; nz: number; h: number; origin: Vec3 };
  /** grid cell of every element and its final physical density ρ̄ */
  elCell: Int32Array;
  rho: Float32Array;
  /** 1 = kept solid (tag 2) */
  passive: Uint8Array;
  /** element tags (1 design, 2 keep, 3 keep free) */
  tags: Uint8Array;
  target: number;
  /** share of the material kept (physical densities, and of the solid voxels ≥ 0.5) */
  volume: number;
  volumeSolid: number;
  /** total compliance Σ fᵀu (N·mm) of the full part and of the design; stiffness ratio = compliance0 / compliance */
  compliance0: number;
  compliance: number;
  history: { c: number; v: number; change: number; beta: number; cg: number; sf?: number }[];
  /** objective and, in mode B, target and reached safety factor of the optimisation model (centre stresses of the
   * relaxed design; the analysis of the final shape is the check) */
  mode: 'stiff' | 'light';
  sfTarget?: number;
  sfModel?: number;
  iterations: number;
  converged: boolean;
  /** method actually used */
  method: { optimizer: 'mma' | 'oc'; filter: 'gauss' | 'cone'; rMin: number; projection: boolean; betaEnd: number; eta: number };
  /** how the final mesh was made (worker): 'exact' Boolean with the original, else the iso surface alone */
  geometry?: 'exact' | 'noOriginal' | 'failed';
  /** design surface: iso surface ρ̄ = 0.5 (2× sampled, smoothed); after exactDesign the final mesh, mm */
  surface: { positions: Float32Array; indices: Uint32Array };
}

export interface TopoInput {
  levels: Level[];
  grid: { nx: number; ny: number; nz: number; h: number; origin: Vec3 };
  /** force vectors of the loaded cases */
  forces: Float64Array[];
  /** volume share of each element (fill fraction of the voxel) */
  elVol: Float64Array;
  /** nodes at supports and loads: without `tags` the elements around them are kept solid */
  keepNodes: Uint8Array;
  /** element tags (1 design, 2 keep, 3 keep free); default: keep around keepNodes, design elsewhere */
  tags?: Uint8Array;
  /** mirror groups (gd/setup.ts mirrorGroups): sensitivities, design and final densities are averaged over each */
  symmetry?: Int32Array[];
  /** mode B: elements whose stress is limited (1); default: design and keep elements */
  stressMask?: Uint8Array;
  /** mode B: material and centre stress matrix for the stress constraint */
  stress?: StressSpec;
  tol?: number;
}

/** stiffness of void relative to solid (smaller makes the multigrid PCG converge badly) */
export const EMIN = 1e-6;
const BETA_MAX = 16;
/** mode B stops sharpening at β = 8: beyond that the stress constraint gets too nonlinear for MMA to hold it */
const BETA_MAX_LIGHT = 8;

/** default tags: elements touching a support or load node are kept solid */
export function defaultTags(L0: Level, keepNodes: Uint8Array): Uint8Array {
  const tags = new Uint8Array(L0.nEl).fill(TAG_DESIGN);
  for (let e = 0; e < L0.nEl; e++) for (let a = 0; a < 8; a++) if (keepNodes[L0.elNodes[e * 8 + a]]) { tags[e] = TAG_KEEP; break; }
  return tags;
}

/** the density pipeline x → ρ̄ for the options (h: voxel edge, mm) */
export function makeChain(grid: TopoInput['grid'], elCell: Int32Array, tags: Uint8Array, opt: { filter: 'gauss' | 'cone'; rMin: number; projection: boolean; beta?: number }) {
  const n = elCell.length;
  const filter: Stage = opt.filter === 'cone'
    ? new ConeFilter(grid.nx, grid.ny, grid.nz, elCell, opt.rMin / grid.h)
    : new GaussFilter(grid.nx, grid.ny, grid.nz, elCell, opt.rMin / (2 * grid.h));
  const heaviside = opt.projection ? new Heaviside(n, opt.beta ?? 1) : null;
  const stages: Stage[] = [filter, ...(heaviside ? [heaviside] : []), new FixTags(tags)];
  return { chain: new Chain(stages, n), heaviside };
}

/**
 * Compliances c_k = f_kᵀu_k of the design ρ̄ and their derivatives with respect to ρ̄ (self-adjoint):
 * ∂c/∂ρ̄_e = −p ρ̄_e^(p−1) (1 − Emin) w_e u_eᵀ K_e u_e. Sets the element weights of the hierarchy; `us` holds the
 * displacements (warm start, updated).
 */
export function compliances(levels: Level[], base: Float64Array, forces: Float64Array[], rho: Float64Array, penal: number,
  us: (Float64Array | undefined)[], tol: number, eMin = EMIN): { c: number[]; dc: Float64Array[]; cgIt: number } {
  const L0 = levels[0], n = L0.nEl;
  const w = L0.elW!;
  for (let e = 0; e < n; e++) w[e] = base[e] * (eMin + (1 - eMin) * rho[e] ** penal);
  reweightHierarchy(levels);
  const K1 = L0.K1, scale = L0.scale, en = L0.elNodes;
  const ue = new Float64Array(24);
  const c: number[] = [], dc: Float64Array[] = [];
  let cgIt = 0;
  forces.forEach((f, k) => {
    const s = solvePCG(levels, f, { tol, x0: us[k] });
    us[k] = s.u;
    cgIt += s.iterations;
    let C = 0;
    for (let i = 0; i < f.length; i++) C += f[i] * s.u[i];
    c.push(C);
    const d = new Float64Array(n);
    for (let e = 0; e < n; e++) {
      for (let a = 0; a < 8; a++) {
        const n3 = en[e * 8 + a] * 3;
        ue[a * 3] = s.u[n3]; ue[a * 3 + 1] = s.u[n3 + 1]; ue[a * 3 + 2] = s.u[n3 + 2];
      }
      let en0 = 0;
      for (let i = 0; i < 24; i++) {
        let t = 0;
        const o = i * 24;
        for (let j = 0; j < 24; j++) t += K1[o + j] * ue[j];
        en0 += ue[i] * t;
      }
      d[e] = -penal * rho[e] ** (penal - 1) * (1 - eMin) * base[e] * scale * en0;
    }
    dc.push(d);
  });
  return { c, dc, cgIt };
}

export function optimizeTopology(inp: TopoInput, opt: TopoOptions, progress?: (p: TopoProgress) => void): TopoResult {
  const { levels, grid, forces, elVol, keepNodes } = inp;
  const L0 = levels[0];
  const n = L0.nEl;
  const penal = opt.penal ?? 3;
  const eMin = opt.eMin ?? EMIN;
  const maxIter = Math.max(1, opt.maxIter ?? 300);
  const target = Math.min(0.95, Math.max(0.05, opt.volume));
  const optimizer = opt.optimizer ?? 'mma';
  const filterKind = opt.filter ?? 'gauss';
  const projection = opt.projection ?? true;
  const rMin = opt.rMin ?? Math.max(3 * grid.h, 1.5);
  const weights = forces.map((_, k) => opt.weights?.[k] ?? 1);
  const base = Float64Array.from(L0.elW ?? new Float64Array(n).fill(1));
  const tags = inp.tags ? Uint8Array.from(inp.tags) : defaultTags(L0, keepNodes);
  const sym = inp.symmetry?.length ? inp.symmetry : null;
  const light = opt.mode === 'light';
  if (light && !inp.stress) throw new Error('mode B needs the stress specification');
  const gLim = 1 / Math.max(1e-6, opt.sfTarget ?? 2);

  const { chain, heaviside } = makeChain(grid, L0.elCell, tags, { filter: filterKind, rMin, projection });
  // design variables: the elements with tag 1
  const design: number[] = [];
  let vDomain = 0, vKeep = 0, vDesign = 0;
  for (let e = 0; e < n; e++) {
    if (tags[e] === TAG_VOID) continue;
    vDomain += elVol[e];
    if (tags[e] === TAG_KEEP) vKeep += elVol[e];
    else { vDesign += elVol[e]; design.push(e); }
  }
  const nd = design.length;
  // mode B: the stress limit holds in design and keep elements (keep zones carry the loads into the design)
  const stressSet = Int32Array.from({ length: n }, (_, e) => e).filter((e) => tags[e] !== TAG_VOID && (!inp.stressMask || inp.stressMask[e] === 1));
  const vTarget = target * vDomain;
  const volumeOf = (rho: Float64Array) => { let s = 0; for (let e = 0; e < n; e++) s += elVol[e] * rho[e]; return s; };

  // start: uniform density with the target volume in the design region (keep solid, keep-free void)
  const x0 = light ? 0.5 : Math.min(1, Math.max(0.05, (vTarget - vKeep) / Math.max(1e-12, vDesign)));
  const x = new Float64Array(n);
  for (let e = 0; e < n; e++) x[e] = tags[e] === TAG_KEEP ? 1 : tags[e] === TAG_VOID ? 0 : x0;
  let rho = chain.forward(x);

  // the full part first: reference compliance and warm start
  const us: (Float64Array | undefined)[] = forces.map(() => undefined);
  const full = compliances(levels, base, forces, new Float64Array(n).fill(1), penal, us, 1e-6);
  const C0 = full.c.reduce((a, b) => a + b, 0);

  const mma = optimizer === 'mma' ? new MMA(nd, 1, { move: opt.move ?? (light ? 0.05 : 0.2) }) : null;
  const dF = new Float64Array(n), gx = new Float64Array(n), dV = new Float64Array(n), gv = new Float64Array(n);
  const xd = new Float64Array(nd), df0d = new Float64Array(nd), dgd = new Float64Array(nd);
  // mode A: volume constraint V/V_target − 1; mode B: objective V/V_domain
  for (let e = 0; e < n; e++) dV[e] = elVol[e] / (light ? vDomain : vTarget);
  const history: TopoResult['history'] = [];
  const lams: (Float64Array | undefined)[] = forces.map(() => undefined);
  const dS = new Float64Array(n), gs = new Float64Array(n);
  let cn = 0, sfNow = 0, gB = 0;
  const betaMax = light ? BETA_MAX_LIGHT : BETA_MAX;
  // mode B step control: a step that makes the stress much worse is taken back and the move limit halved
  // (the linearised stress constraint can point the wrong way once a member gets thin)
  const move0 = opt.move ?? (light ? 0.05 : 0.2);
  let xAcc: Float64Array | null = null, gAcc = Infinity, rejects = 0;
  let cRef: number[] | null = null;
  let C = C0, change = 1, it = 0, converged = false, beta = 1, betaSince = 0, ok = 0;
  const proj = () => projections(grid, L0.elCell, rho);
  // β steps every 40 iterations at most; a smaller budget (fast mode) still reaches β = 16 with time to settle
  const betaEvery = Math.max(10, Math.min(40, Math.floor((maxIter - 20) / 5)));

  for (it = 1; it <= maxIter; it++) {
    // the design update needs only a rough solution while the projection is soft; the warm start keeps it cheap
    const tol = projection ? (beta <= 2 ? 1e-3 : beta <= 8 ? 1e-4 : 1e-6) : 1e-5;
    const s = compliances(levels, base, forces, rho, penal, us, tol, eMin);
    C = s.c.reduce((a, b) => a + b, 0);
    if (!cRef) cRef = s.c.map((c) => Math.max(c, 1e-300));
    let g: number;
    let cg = s.cgIt;
    if (light) {
      // objective: material share; constraint: normalised stress p-norm ≤ 1 / SF_target
      const st = stressPNorm(levels, us as Float64Array[], rho, stressSet, inp.stress!, base, penal, eMin, lams, tol);
      cg += st.cgIt;
      const cNew = st.pn > 0 ? st.maxG / st.pn : 1;
      cn = cn === 0 ? cNew : 0.5 * cNew + 0.5 * cn;
      sfNow = st.maxG > 0 ? 1 / st.maxG : Infinity;
      gB = (cn * st.pn) / gLim - 1;
      g = gB;
      if (xAcc && mma && gB > Math.max(0.05, gAcc + 0.25) && rejects < 6) {
        // back to the last accepted design with half the move limit; solve it again next iteration
        for (let j = 0; j < nd; j++) x[design[j]] = xAcc[j];
        if (sym) symmetrize(sym, x);
        rho = chain.forward(x);
        mma.move = Math.max(0.005, mma.move * 0.5);
        mma.resetAsymptotes();
        rejects++;
        history.push({ c: C, v: volumeOf(rho) / vDomain, change: 0, beta, cg, sf: sfNow });
        continue;
      }
      rejects = 0;
      xAcc = Float64Array.from(design, (e) => x[e]);
      gAcc = gB;
      mma && (mma.move = Math.min(move0, mma.move * 1.2));
      for (let e = 0; e < n; e++) dS[e] = (cn / gLim) * st.dpn[e];
      chain.backward(dV, gx);
      chain.backward(dS, gs);
      if (sym) { symmetrize(sym, gx); symmetrize(sym, gs); }
      for (let j = 0; j < nd; j++) { const e = design[j]; xd[j] = x[e]; df0d[j] = gx[e]; dgd[j] = gs[e]; }
    } else {
      dF.fill(0);
      forces.forEach((_, k) => { const f = weights[k] / cRef![k]; const d = s.dc[k]; for (let e = 0; e < n; e++) dF[e] += f * d[e]; });
      chain.backward(dF, gx);
      chain.backward(dV, gv);
      if (sym) { symmetrize(sym, gx); symmetrize(sym, gv); }
      g = volumeOf(rho) / vTarget - 1;
      for (let j = 0; j < nd; j++) { const e = design[j]; xd[j] = x[e]; df0d[j] = gx[e]; dgd[j] = gv[e]; }
    }

    if (mma) change = mma.update(xd, 0, 1, df0d, [g], [dgd]);
    else if (light) throw new Error('mode B needs MMA');
    else {
      // optimality criteria: x ← x · √(−dF/dx / (λ dV/dx)), bisection on λ for the volume
      const move = 0.2, xOld = Float64Array.from(xd);
      let l1 = 0, l2 = 1e9;
      for (let b = 0; b < 80 && (l2 - l1) / (l1 + l2 + 1e-300) > 1e-6; b++) {
        const lm = 0.5 * (l1 + l2);
        for (let j = 0; j < nd; j++) {
          const be = Math.sqrt(Math.max(0, -df0d[j]) / (lm * Math.max(dgd[j], 1e-300)));
          x[design[j]] = Math.max(0, Math.max(xOld[j] - move, Math.min(1, Math.min(xOld[j] + move, xOld[j] * be))));
        }
        if (volumeOf(chain.forward(x)) > vTarget) l1 = lm; else l2 = lm;
      }
      change = 0;
      for (let j = 0; j < nd; j++) { xd[j] = x[design[j]]; change = Math.max(change, Math.abs(xd[j] - xOld[j])); }
    }
    for (let j = 0; j < nd; j++) x[design[j]] = xd[j];
    if (sym) symmetrize(sym, x);
    rho = chain.forward(x);
    const v = volumeOf(rho) / vDomain;
    history.push({ c: C, v, change, beta, cg, ...(light ? { sf: sfNow } : {}) });
    progress?.({
      topoIt: it, topoMax: maxIter, topoC: C / C0, topoVol: v, topoChange: change, topoBeta: beta, ...(light ? { topoSF: sfNow } : {}),
      ...(it % 2 === 1 || change < 0.01 ? { topoProj: proj() } : {}),
    });

    // stop: sharp projection, settled design, volume met – five times in a row (OC: the top3d rule)
    if (!mma) { if (change <= 0.01) { converged = true; break; } continue; }
    const feasible = light ? gB <= 0.01 : volumeOf(rho) / vTarget - 1 <= 1e-3;
    ok = (!projection || beta >= betaMax) && change < 0.01 && feasible ? ok + 1 : 0;
    if (ok >= 5) { converged = true; break; }
    betaSince++;
    // no step in the last iterations: the volume needs a few iterations to settle after a step
    if (heaviside && beta < betaMax && it <= maxIter - 10 && (change < 0.01 || betaSince >= betaEvery) && (!light || gB <= 0.02)) {
      beta *= 2;
      heaviside.beta = beta;
      betaSince = 0;
      ok = 0;
      mma.resetAsymptotes();
      // the design itself is unchanged; only its projection gets sharper
      rho = chain.forward(x);
      // the sharper projection is the new reference of the step control
      gAcc = Infinity;
    }
  }

  // A short budget can end before the volume has settled after the last β step: the threshold η of the projection
  // is moved so that the final design meets the volume exactly (volume-preserving projection, Wang et al. 2011).
  if (!light && heaviside && Math.abs(volumeOf(rho) / vTarget - 1) > 2e-3) {
    let lo = 0.05, hi = 0.95;
    for (let b = 0; b < 50; b++) {
      heaviside.eta = 0.5 * (lo + hi);
      rho = chain.forward(x);
      if (volumeOf(rho) > vTarget) lo = heaviside.eta; else hi = heaviside.eta;
    }
  }
  // mirror images bit-identical (the filter over a voxelised domain is symmetric only up to round-off)
  if (sym) { rho = Float64Array.from(rho); symmetrize(sym, rho); }
  // final design solved accurately
  const fin = compliances(levels, base, forces, rho, penal, us, 1e-6, eMin);
  C = fin.c.reduce((a, b) => a + b, 0);
  let sfModel: number | undefined;
  if (light) {
    const st = stressPNorm(levels, us as Float64Array[], rho, stressSet, inp.stress!, base, penal, eMin, lams, 1e-6);
    sfModel = st.maxG > 0 ? 1 / st.maxG : Infinity;
  }
  // leave the hierarchy as it was (the analysis data still refers to the full part)
  L0.elW!.set(base);
  reweightHierarchy(levels);

  const rhoOut = Float32Array.from(rho);
  let vSolid = 0;
  for (let e = 0; e < n; e++) if (tags[e] !== TAG_VOID && rho[e] >= 0.5) vSolid += elVol[e];
  const passive = new Uint8Array(n);
  for (let e = 0; e < n; e++) passive[e] = tags[e] === TAG_KEEP ? 1 : 0;
  return {
    grid, elCell: Int32Array.from(L0.elCell), rho: rhoOut, passive, tags, target,
    volume: volumeOf(rho) / vDomain, volumeSolid: vSolid / vDomain,
    compliance0: C0, compliance: C, history, iterations: Math.min(it, maxIter), converged,
    method: { optimizer, filter: filterKind, rMin, projection, betaEnd: beta, eta: heaviside?.eta ?? 0.5 },
    mode: light ? 'light' : 'stiff', ...(light ? { sfTarget: 1 / gLim, sfModel } : {}),
    surface: designSurface(grid, L0.elCell, rhoOut, tags),
  };
}

/**
 * Iso surface ρ̄ = 0.5, sampled 2× finer, Taubin-smoothed (gd/geometry.ts); vertices in or next to a keep cell stay
 * where they are (the keep zones are replaced by the original geometry afterwards, see exactDesign).
 */
export function designSurface(grid: TopoInput['grid'], elCell: Int32Array, rho: ArrayLike<number>, tags: Uint8Array): TopoResult['surface'] {
  const { nx, ny, nz, h, origin } = grid;
  const near = new Uint8Array(nx * ny * nz);
  for (let e = 0; e < elCell.length; e++) {
    if (tags[e] !== TAG_KEEP) continue;
    const c = elCell[e], i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny));
    for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const a = i + di, b = j + dj, cc = k + dk;
      if (a >= 0 && b >= 0 && cc >= 0 && a < nx && b < ny && cc < nz) near[a + nx * (b + ny * cc)] = 1;
    }
  }
  const iso = isoSurface(grid, elCell, rho, 'volume', 2);
  return taubin(iso, 10, 0.5, -0.53, (x, y, z) => {
    const i = Math.floor((x - origin[0]) / h), j = Math.floor((y - origin[1]) / h), k = Math.floor((z - origin[2]) / h);
    return i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && near[i + nx * (j + ny * k)] === 1;
  });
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
