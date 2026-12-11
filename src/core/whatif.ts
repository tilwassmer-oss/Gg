/**
 * "What if" evaluation of a finished analysis without re-solving.
 *
 * The model is linear. For load case c scaled by λ and a material with density ρ and modulus E
 * (same Poisson ratio assumed):
 *   σ = ρs·σ_G + λ·σ_c,     u = (ρs·u_G + λ·u_c) · E0/E,     R = ρs·R_G + λ·R_c
 * with ρs = ρ/ρ0 (0 if self weight is off). Stress tensors are stored per node, so every derived
 * quantity (von Mises, principal stresses, layer adhesion for any print direction) can be evaluated.
 *
 * Several materials (review D2.4, `base.parts`): every node carries its material (allowable stress, layer check);
 * the main material can then not be swapped without a new analysis (E no longer scales uniformly), so
 * the scaling factors for E and density stay 1.
 */
import { rate, type Limits, type Rating } from './evaluate';
import { allowableStress, compressionRatio, layerAllowable, printable, type Material } from './materials';
import type { Vec3 } from './mesh';
import { equivalentStress, LAYER_SHEAR_WEIGHT, layerEq, layerStress, vonMises6 } from './tensor';

/**
 * 4: optional materials per body (`base.parts`, `nodes.part`, `display.part`); 5: optional local refinement
 * (`refine`, `base.refine`); 6: optional non-linear analysis (`nonlinear`). Older results stay readable.
 */
export const RESULT_VERSION = 6;
export const READABLE_RESULT_VERSIONS = [3, 4, 5, 6];

export interface CaseInfo {
  name: string;
  /** sum of the force loads, kg */
  totalKg: number;
  forceN: number;
  torqueNmm: number;
  hasLoad: boolean;
  /** f·u of the computed case with the base material, N·mm */
  compliance: number;
  /** false if the forces of the case act in different directions (no single stiffness value) */
  parallel?: boolean;
  /** the case has a point load (radius below a voxel): no stiffness value */
  pointLoad?: boolean;
}

export interface CaseFields {
  /** stress tensor per point, 6 each */
  sL: Float32Array;
  /** displacement per point, 3 each */
  uL: Float32Array;
}

export interface ResultData {
  version: 3 | 4 | 5 | 6;
  base: {
    /** material the analysis was run with */
    E: number;
    nu: number;
    density: number;
    selfWeight: boolean;
    /** part volume, mm³ */
    volume: number;
    /** material volume (less than `volume` with sparse infill), mm³; absent in older results */
    solidVolume?: number;
    voxelSize: number;
    voxels: number;
    dofs: number;
    iterations: number;
    seconds: number;
    warnings: string[];
    cases: CaseInfo[];
    /** bodies with their own material; nodes / display points with part index i + 1 use parts[i] */
    parts?: ResultPart[];
    /** local refinement around the weak point: size and cost, or why it was not done */
    refine?: { voxels: number; iterations: number; seconds: number } | { skipped: string };
  };
  grid: { nx: number; ny: number; nz: number; h: number; origin: Vec3; occ: Uint8Array };
  nodes: {
    /** grid node index per FE node */
    grid: Int32Array;
    /** 1 = node is used for the evaluation (not next to supports / load patches) */
    candidate: Uint8Array;
    sG: Float32Array;
    uG: Float32Array;
    cases: CaseFields[];
    /** material per node: 0 = main material, i + 1 = base.parts[i] (absent = all main material) */
    part?: Uint8Array;
    /** equivalent plastic strain (only in the view of a non-linear load step) */
    peeq?: Float32Array;
  };
  display: {
    positions: Float32Array;
    indices: Uint32Array;
    sG: Float32Array;
    uG: Float32Array;
    cases: CaseFields[];
    part?: Uint8Array;
    peeq?: Float32Array;
  };
  /** force exerted by the part on each support (N), for self weight and per load case */
  reactions: { G: Vec3; L: Vec3[] }[];
  /**
   * Submodel around the weak point (review D2.1): within [lo, hi] its nodes replace the coarse nodes in the
   * evaluation (the display points there already carry its values).
   */
  refine?: RefineData;
  /** linear buckling factors and modes per case (optional) */
  buckling?: BucklingData;
  /** non-linear analysis of one load case up to failure (see nonlinear.ts) */
  nonlinear?: NonlinearData;
}

export interface NonlinearStep {
  /** load factor of the case (self weight always fully on) */
  factor: number;
  /** Cauchy stress (6), displacement (3), equivalent plastic strain (1) per FE node / display point */
  nodes: { s: Float32Array; u: Float32Array; peeq: Float32Array };
  display: { s: Float32Array; u: Float32Array; peeq: Float32Array };
}

export interface NonlinearData {
  caseIndex: number;
  plastic: boolean;
  geometric: boolean;
  /** load factor at failure, null if none was found up to the limit of the load stepping */
  failFactor: number | null;
  failure: 'fracture' | 'strength' | 'layer' | 'collapse' | 'none' | 'ownWeight';
  failPoint: Vec3 | null;
  /** linear load factor at which the characteristic strength is reached (for comparison) */
  linearFactor: number;
  curve: { factor: number; disp: number; maxStress: number; maxPeeq: number; util: number; iterations: number }[];
  /** a few load steps with their fields, ascending (the last one is the last equilibrium before failure) */
  steps: NonlinearStep[];
  /** the failure load lies between these factors (last equilibrium, first failed step); absent in older results */
  bracket?: [number, number] | null;
  /** Newton iterations and tangent products */
  iterations: number;
  cgIterations: number;
  seconds: number;
  /** main material of the analysis (the failure load holds for it only); density … compression absent in older results */
  material: { id: string; E: number; strength: number; density?: number; elongation?: number; compression?: number };
  /** flow curve per material (main material first) */
  flow: { yield: number; ultimate: number; epsU: number; epsF: number; ratio?: number }[];
  /** build direction of the layer check of the run (absent in older results: not compared) */
  printDir?: Vec3 | null;
}

/**
 * Whether the non-linear result applies to a scenario: same main material (as far as it enters the run) and same
 * layer check. Otherwise it belongs to another material and only the linear analysis can be rescaled.
 */
export function nonlinearApplies(d: ResultData, material: Material, printDir: Vec3 | null | undefined): boolean {
  const nl = d.nonlinear;
  if (!nl) return false;
  const m = nl.material;
  const same = (a: number | undefined, b: number | undefined) => a === undefined || b === undefined || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));
  if (m.id !== material.id || !same(m.E, material.E) || !same(m.strength, material.strength)) return false;
  if (!same(m.density, material.density) || !same(m.elongation, material.elongation) || !same(m.compression, compressionRatio(material))) return false;
  if (nl.printDir !== undefined) {
    const a = nl.printDir, b = printDir ?? null;
    if (!a !== !b) return false;
    if (a && b && a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0.999) return false;
  }
  return true;
}

/** linear buckling analysis per load case (see buckling.ts) */
export interface BucklingData {
  /** per case: critical load factor at the computed E (null = no buckling, e.g. tension), mode (max |φ| = 1) */
  cases: ({ factor: number | null; point: Vec3 | null; nodes: Float32Array; display: Float32Array } | null)[];
  seconds: number;
}

export interface RefineData {
  lo: Vec3;
  hi: Vec3;
  /** voxel size of the submodel, mm */
  h: number;
  nodes: {
    /** position, 3 per node */
    pos: Float32Array;
    candidate: Uint8Array;
    sG: Float32Array;
    uG: Float32Array;
    cases: CaseFields[];
    part?: Uint8Array;
  };
}

/** A set of evaluated nodes with their fields for one load case. */
export interface NodeSet {
  /** 1 = evaluated */
  use: Uint8Array;
  sG: Float32Array;
  uG: Float32Array;
  sL: Float32Array;
  uL: Float32Array;
  part?: Uint8Array;
  peeq?: Float32Array;
  pos: (n: number) => Vec3;
}

const replacedCache = new WeakMap<Uint8Array, { lo: Vec3; use: Uint8Array }>();

/** The node sets of the evaluation: the coarse nodes (without those the refinement replaces) and the refined ones. */
export function evaluationNodes(d: ResultData, ci: number): NodeSet[] {
  const r = d.refine;
  let use = d.nodes.candidate;
  if (r) {
    // the mask depends only on the candidates and the box: computed once (scaled results share both)
    const cached = replacedCache.get(use);
    if (cached && cached.lo === r.lo) use = cached.use;
    else {
      const own = Uint8Array.from(use);
      for (let n = 0; n < own.length; n++) {
        if (!own[n]) continue;
        const p = nodePosition(d, n);
        if (p[0] >= r.lo[0] && p[0] <= r.hi[0] && p[1] >= r.lo[1] && p[1] <= r.hi[1] && p[2] >= r.lo[2] && p[2] <= r.hi[2]) own[n] = 0;
      }
      replacedCache.set(use, { lo: r.lo, use: own });
      use = own;
    }
  }
  const sets: NodeSet[] = [{
    use, sG: d.nodes.sG, uG: d.nodes.uG, sL: d.nodes.cases[ci].sL, uL: d.nodes.cases[ci].uL, part: d.nodes.part,
    peeq: d.nodes.peeq, pos: (n) => nodePosition(d, n),
  }];
  if (r) {
    const P = r.nodes.pos;
    sets.push({
      use: r.nodes.candidate, sG: r.nodes.sG, uG: r.nodes.uG, sL: r.nodes.cases[ci].sL, uL: r.nodes.cases[ci].uL,
      part: r.nodes.part, pos: (n) => [P[n * 3], P[n * 3 + 1], P[n * 3 + 2]],
    });
  }
  return sets;
}

export interface ResultPart {
  name: string;
  material: Material;
  /** body volume, mm³ */
  volume: number;
}

export type CaseSel = number | 'envelope';

/** Material of every part index (0 = the scenario's main material). */
export function partMaterials(d: ResultData, main: Material): Material[] {
  return [main, ...(d.base.parts ?? []).map((p) => p.material)];
}

export interface Scenario {
  material: Material;
  limits: Limits;
  /** load case (default 0) or the envelope of all cases */
  caseIndex?: CaseSel;
  /** load factor of the case (1 = as computed); alternatively `kg` = total force load */
  factor?: number;
  kg?: number;
  /** build direction (unit vector) to check layer adhesion; null = isotropic */
  printDir?: Vec3 | null;
  /** ignore a non-linear result (material comparison: all rows on the same, linear basis) */
  linearOnly?: boolean;
}

export type Stiffness = { kind: 'force'; NPerMm: number } | { kind: 'torque'; NmPerDeg: number } | null;

export interface Evaluation {
  caseIndex: number;
  factor: number;
  allowable: number;
  layerAllowable: number | null;
  /** max von Mises over the evaluated nodes */
  maxStress: number;
  /** max layer adhesion stress √(σn₊² + τ²), null without print direction */
  maxLayerStress: number | null;
  safetyFactor: number;
  /** criterion that limits the safety factor */
  governing: 'vm' | 'layer' | 'buckling' | 'nonlinear';
  /**
   * what the failure load and the rating rest on: the linear analysis (stress limit, + buckling) or, when it was
   * computed for this case and material, the non-linear analysis (+ buckling)
   */
  basis: 'linear' | 'nonlinear';
  /** failure load factor of the linear strength check alone, with reduction (for the overview of the checks) */
  linearHoldsFactor: number | null;
  /** expected failure load factor without the reduction (holdsFactor / reduction): what a test should show on average */
  expectedFactor: number | null;
  /** the same as total force load, kg (null without force load) */
  expectedKg: number | null;
  rating: Rating;
  /** total force load at failure (SF = 1), kg; null if the case has no force load */
  holdsKg: number | null;
  /** load factor at failure; null if the case has no load; Infinity if unbounded */
  holdsFactor: number | null;
  /** load (kg) / factor up to which the rating stays green (SF ≥ limits.green) */
  recommendedKg: number | null;
  recommendedFactor: number | null;
  failsUnderOwnWeight: boolean;
  weakPoint: Vec3 | null;
  maxDisplacement: number;
  massG: number;
  stiffness: Stiffness;
  /** critical buckling load factor of the case for this material (without reduction), if computed */
  bucklingFactor?: number | null;
}

export interface Factors {
  lambda: number;
  rhoScale: number;
  eScale: number;
}

export function caseOf(d: ResultData, sel: CaseSel | undefined): number {
  return typeof sel === 'number' ? Math.min(Math.max(0, sel), d.base.cases.length - 1) : 0;
}

export function factors(d: ResultData, sc: Pick<Scenario, 'kg' | 'factor' | 'material' | 'caseIndex'>): Factors {
  const c = d.base.cases[caseOf(d, sc.caseIndex)];
  const lambda = sc.factor ?? (sc.kg !== undefined && c && c.totalKg > 0 ? sc.kg / c.totalKg : 1);
  const multi = !!d.base.parts?.length;
  return {
    lambda: c?.hasLoad ? lambda : 0,
    rhoScale: d.base.selfWeight ? (multi ? 1 : sc.material.density / d.base.density) : 0,
    eScale: multi ? 1 : d.base.E / sc.material.E,
  };
}

/** Combined stress tensor at point i into out[0..5]. */
export function stressAt(sG: ArrayLike<number>, sL: ArrayLike<number>, i: number, f: Factors, out: Float64Array): Float64Array {
  const o = i * 6;
  for (let k = 0; k < 6; k++) out[k] = f.rhoScale * sG[o + k] + f.lambda * sL[o + k];
  return out;
}

/** Combined displacement vector at point i into out[0..2]. */
export function dispAt(uG: ArrayLike<number>, uL: ArrayLike<number>, i: number, f: Factors, out: Float64Array): Float64Array {
  const o = i * 3;
  for (let k = 0; k < 3; k++) out[k] = (f.rhoScale * uG[o + k] + f.lambda * uL[o + k]) * f.eScale;
  return out;
}

export function nodePosition(d: ResultData, n: number): Vec3 {
  const { nx, ny, h, origin } = d.grid;
  const gx = nx + 1, gy = ny + 1;
  const gn = d.nodes.grid[n];
  const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
  return [origin[0] + i * h, origin[1] + j * h, origin[2] + k * h];
}

/** Smallest root ≥ lo and < hi of a x² + b x + c (c = value at 0), or Infinity. */
function firstRoot(a: number, b: number, c: number, lo: number, hi: number): number {
  const at = (x: number) => (a * x + b) * x + c;
  if (at(lo) >= 0) return lo;
  let roots: number[];
  if (Math.abs(a) < 1e-300) roots = Math.abs(b) > 0 ? [-c / b] : [];
  else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return Infinity;
    const s = Math.sqrt(disc);
    roots = [(-b - s) / (2 * a), (-b + s) / (2 * a)].sort((x, y) => x - y);
  }
  for (const r of roots) if (r >= lo && r < hi) return r;
  return Infinity;
}

/**
 * Smallest μ ≥ 0 with layer stress √(max(σn,0)² + τ²) = S for σ = σ0 + μ σ1.
 * σn and τ-vector are linear in μ: σn = a0 + μ a1, t = t0 + μ t1.
 */
function layerFailureFactor(s0: Float64Array, s1: Float64Array, b: Vec3, S: number): number {
  const tr = (s: Float64Array): Vec3 => [
    s[0] * b[0] + s[3] * b[1] + s[5] * b[2],
    s[3] * b[0] + s[1] * b[1] + s[4] * b[2],
    s[5] * b[0] + s[4] * b[1] + s[2] * b[2],
  ];
  const T0 = tr(s0), T1 = tr(s1);
  const a0 = T0[0] * b[0] + T0[1] * b[1] + T0[2] * b[2];
  const a1 = T1[0] * b[0] + T1[1] * b[1] + T1[2] * b[2];
  const t0 = [T0[0] - a0 * b[0], T0[1] - a0 * b[1], T0[2] - a0 * b[2]];
  const t1 = [T1[0] - a1 * b[0], T1[1] - a1 * b[1], T1[2] - a1 * b[2]];
  // shear part: 3|t0 + μ t1|² - S²
  const w = LAYER_SHEAR_WEIGHT;
  const qa = w * (t1[0] * t1[0] + t1[1] * t1[1] + t1[2] * t1[2]);
  const qb = w * 2 * (t0[0] * t1[0] + t0[1] * t1[1] + t0[2] * t1[2]);
  const qc = w * (t0[0] * t0[0] + t0[1] * t0[1] + t0[2] * t0[2]) - S * S;
  // with tension across the layers add (a0 + μ a1)²
  const na = qa + a1 * a1, nb = qb + 2 * a0 * a1, nc = qc + a0 * a0;
  // intervals where σn ≥ 0 / < 0
  const brk = a1 !== 0 ? -a0 / a1 : Infinity;
  const segs: [number, number][] = brk > 0 && Number.isFinite(brk) ? [[0, brk], [brk, Infinity]] : [[0, Infinity]];
  for (const [lo, hi] of segs) {
    const mid = Number.isFinite(hi) ? (lo + hi) / 2 : lo + 1;
    const tension = a0 + mid * a1 >= 0;
    const r = tension ? firstRoot(na, nb, nc, lo, hi) : firstRoot(qa, qb, qc, lo, hi);
    if (Number.isFinite(r)) return r;
  }
  return Infinity;
}

function evaluateCase(d: ResultData, sc: Scenario, ci: number): Evaluation {
  const f = factors(d, { ...sc, caseIndex: ci });
  const info = d.base.cases[ci];
  const allowable = allowableStress(sc.material);
  const b = sc.printDir ?? null;
  const lAllow = b ? layerAllowable(sc.material) : null;
  // per material: allowable stress and layer allowable (bodies that cannot be printed get no layer check)
  const mats = partMaterials(d, sc.material);
  const allowOf = mats.map(allowableStress);
  // compressive / tensile strength ratio per material (plastics: pressure-dependent criterion, metals: von Mises)
  const ratioOf = mats.map(compressionRatio);
  const layerOf = mats.map((m, i) => (b && (i === 0 || printable(m)) ? layerAllowable(m) : null));
  const sets = evaluationNodes(d, ci);
  const s = new Float64Array(6), s0 = new Float64Array(6), s1 = new Float64Array(6), u = new Float64Array(3);
  let maxStress = 0, maxLayer = 0, maxUtil = 0, weak: Vec3 | null = null, governing: Evaluation['governing'] = 'vm';
  let maxDisplacement = 0;
  for (const { use, sG, uG, uL, sL, part, pos } of sets) {
    for (let n = 0; n < use.length; n++) {
      // not at excluded spots: under a point load the displacement is singular (grows with every refinement);
      // at clamp rims it is zero anyway
      if (!use[n]) continue;
      dispAt(uG, uL, n, f, u);
      const dm = Math.hypot(u[0], u[1], u[2]);
      if (dm > maxDisplacement) maxDisplacement = dm;
      stressAt(sG, sL, n, f, s);
      const vm = vonMises6(s);
      if (vm > maxStress) maxStress = vm;
      const pm = part ? part[n] : 0;
      const la = layerOf[pm];
      let util = equivalentStress(s, 0, ratioOf[pm]) / allowOf[pm], gov: 'vm' | 'layer' = 'vm';
      if (b && la) {
        const { sn, tau } = layerStress(s, 0, b);
        const le = layerEq(sn, tau);
        if (le > maxLayer) maxLayer = le;
        if (le / la > util) { util = le / la; gov = 'layer'; }
      }
      if (util > maxUtil) { maxUtil = util; weak = pos(n); governing = gov; }
    }
  }

  // failure load factor μ: smallest μ ≥ 0 with utilisation(ρs σG + μ σc) = target
  const loadFactorAt = (target: number) => {
    let best = Infinity;
    for (const { use, sG, sL, part } of sets)
      for (let n = 0; n < use.length && best > 0; n++) {
        if (!use[n]) continue;
        const pm = part ? part[n] : 0;
        const al = allowOf[pm] * target, ll = layerOf[pm] ? layerOf[pm]! * target : null;
        const a2 = al * al;
        for (let k = 0; k < 6; k++) { s0[k] = f.rhoScale * sG[n * 6 + k]; s1[k] = sL[n * 6 + k]; }
        // σv² + (r − 1) σa I1 − r σa² = 0 (von Mises for r = 1, tensor.equivalentStress) with σ = σ0 + μ σ1:
        // quadratic in μ, A μ² + B μ + C = 0
        const rr = ratioOf[pm], k1 = (rr - 1) * al;
        const vmA = quad(s1, s1), vmB = 2 * quad(s0, s1) + k1 * (s1[0] + s1[1] + s1[2]);
        const vmC = quad(s0, s0) + k1 * (s0[0] + s0[1] + s0[2]) - rr * a2;
        let mu = firstRoot(vmA, vmB, vmC, 0, Infinity);
        if (b && ll) mu = Math.min(mu, layerFailureFactor(s0, s1, b, ll));
        if (mu < best) best = mu;
      }
    return best;
  };
  let holdsFactor: number | null = null;
  let linearHoldsFactor: number | null = null;
  let recommendedFactor: number | null = null;
  let failsUnderOwnWeight = false;
  if (info.hasLoad) {
    const best = loadFactorAt(1);
    recommendedFactor = sc.limits.green > 0 ? loadFactorAt(1 / sc.limits.green) : best;
    holdsFactor = best;
    linearHoldsFactor = best;
    failsUnderOwnWeight = best === 0 && f.rhoScale > 0;
  } else if (maxUtil >= 1 && f.rhoScale > 0) {
    failsUnderOwnWeight = true;
  }
  let safetyFactor = maxUtil > 0 ? 1 / maxUtil : Infinity;
  // buckling: λ_cr scales with E (stresses of the linear solution do not depend on it); allowed = λ_cr × reduction
  const bk = d.buckling?.cases[ci];
  let bucklingFactor: number | null | undefined;
  if (bk) {
    bucklingFactor = bk.factor === null ? null : bk.factor / f.eScale;
    if (bucklingFactor !== null && info.hasLoad) {
      const allowB = bucklingFactor * sc.material.reduction;
      if (holdsFactor === null || allowB < holdsFactor) holdsFactor = allowB;
      const recB = sc.limits.green > 0 ? allowB / sc.limits.green : allowB;
      if (recommendedFactor === null || recB < recommendedFactor) recommendedFactor = recB;
      const sfB = f.lambda > 0 ? allowB / f.lambda : Infinity;
      if (sfB < safetyFactor) { safetyFactor = sfB; governing = 'buckling'; weak = bk.point ?? weak; }
    }
  }

  // the non-linear analysis of this case and material replaces the linear strength check (it is the same check
  // without the linear assumptions); the buckling limit stays, the non-linear run follows the ideal geometry and
  // misses a bifurcation without imperfection
  const nl = d.nonlinear;
  let basis: Evaluation['basis'] = 'linear';
  if (!sc.linearOnly && nl && nl.caseIndex === ci && info.hasLoad && nonlinearApplies(d, sc.material, b) && f.eScale === 1) {
    if (nl.failure === 'ownWeight') {
      basis = 'nonlinear'; governing = 'nonlinear'; weak = nl.failPoint ?? weak;
      holdsFactor = 0; recommendedFactor = 0; failsUnderOwnWeight = true; safetyFactor = 0;
    } else if (nl.failFactor !== null && nl.failure !== 'none') {
      basis = 'nonlinear';
      let holds = nl.failFactor * sc.material.reduction, gov: Evaluation['governing'] = 'nonlinear', wp = nl.failPoint ?? weak;
      if (bucklingFactor) {
        const allowB = bucklingFactor * sc.material.reduction;
        if (allowB < holds) { holds = allowB; gov = 'buckling'; wp = bk?.point ?? wp; }
      }
      holdsFactor = holds;
      recommendedFactor = sc.limits.green > 0 ? holds / sc.limits.green : holds;
      failsUnderOwnWeight = false;
      safetyFactor = f.lambda > 0 ? holds / f.lambda : Infinity;
      governing = gov; weak = wp;
    }
  }

  let stiffness: Stiffness = null;
  if (info.hasLoad && info.compliance > 0 && info.parallel !== false && !info.pointLoad) {
    const C = info.compliance * f.eScale; // compliance scales with 1/E (eScale = E0/E)
    if (info.torqueNmm === 0 && info.forceN > 0) stiffness = { kind: 'force', NPerMm: (info.forceN * info.forceN) / C };
    else if (info.forceN === 0 && info.torqueNmm > 0)
      stiffness = { kind: 'torque', NmPerDeg: ((info.torqueNmm * info.torqueNmm) / C / 1000) * (Math.PI / 180) };
  }
  return {
    caseIndex: ci,
    factor: f.lambda,
    allowable,
    layerAllowable: lAllow,
    maxStress,
    maxLayerStress: b ? maxLayer : null,
    safetyFactor,
    governing,
    basis,
    linearHoldsFactor,
    expectedFactor: holdsFactor === null ? null : sc.material.reduction > 0 ? holdsFactor / sc.material.reduction : Infinity,
    expectedKg: holdsFactor !== null && info.totalKg > 0 && sc.material.reduction > 0 ? (holdsFactor / sc.material.reduction) * info.totalKg : null,
    rating: rate(safetyFactor, sc.limits),
    holdsKg: holdsFactor !== null && info.totalKg > 0 ? holdsFactor * info.totalKg : null,
    holdsFactor,
    recommendedKg: recommendedFactor !== null && info.totalKg > 0 ? recommendedFactor * info.totalKg : null,
    recommendedFactor,
    failsUnderOwnWeight,
    weakPoint: weak,
    maxDisplacement,
    massG: massOf(d, sc.material),
    stiffness,
    ...(bk ? { bucklingFactor } : {}),
  };
}

/** Mass in g: main material for everything that is no listed body. */
function massOf(d: ResultData, main: Material): number {
  const total = d.base.solidVolume ?? d.base.volume;
  let rest = total, g = 0;
  for (const p of d.base.parts ?? []) {
    const v = Math.min(p.volume, rest);
    g += p.material.density * v;
    rest -= v;
  }
  return (g + main.density * rest) / 1000;
}

function quad(a: Float64Array, b: Float64Array): number {
  return (
    0.5 * ((a[0] - a[1]) * (b[0] - b[1]) + (a[1] - a[2]) * (b[1] - b[2]) + (a[2] - a[0]) * (b[2] - b[0])) +
    3 * (a[3] * b[3] + a[4] * b[4] + a[5] * b[5])
  );
}

/** Evaluate one load case, or the envelope: the case with the lowest safety factor, with all its values. */
export function evaluateScenario(d: ResultData, sc: Scenario): Evaluation {
  if (sc.caseIndex !== 'envelope') return evaluateCase(d, sc, caseOf(d, sc.caseIndex));
  const all = d.base.cases.map((_, c) => evaluateCase(d, sc, c));
  let worst = all[0];
  for (const ev of all) if (ev.safetyFactor < worst.safetyFactor) worst = ev;
  // every value of the envelope belongs to the governing case (caseIndex says which one)
  return worst;
}

export interface MaterialRow extends Evaluation {
  material: Material;
}

export function compareMaterials(d: ResultData, materials: Material[], sc: Omit<Scenario, 'material'>): MaterialRow[] {
  return materials.map((material) => ({ material, ...evaluateScenario(d, { ...sc, material }) }));
}

/** Support forces (force of the part on each support, N) for a scenario (independent of E). */
export function reactionsFor(d: ResultData, sc: Scenario): Vec3[] {
  const ci = caseOf(d, sc.caseIndex);
  const f = factors(d, { ...sc, caseIndex: ci });
  return d.reactions.map((r) => [0, 1, 2].map((k) => f.rhoScale * r.G[k] + f.lambda * (r.L[ci]?.[k] ?? 0)) as Vec3);
}

/** A load reduced to what matters for rescaling: its case, its magnitude and everything else as a key. */
export interface ScalableLoad {
  case: number;
  /** kg for forces, N·m for torques */
  magnitude: number;
  /** all other properties (region, kind, direction, point, …); equal keys = same load up to its magnitude */
  key: string;
}

/**
 * Factors per load case that turn the computed loads into the edited ones, or null if a new analysis is needed.
 * Possible when only magnitudes changed and, within each case, all loads changed by the same ratio (always the case
 * with one load per case). Linear elasticity: every case field then simply scales with its factor.
 */
export function loadScaling(computed: ScalableLoad[], edited: ScalableLoad[], nCases: number): number[] | null {
  if (computed.length !== edited.length) return null;
  const lambda: (number | null)[] = new Array(nCases).fill(null);
  for (let i = 0; i < computed.length; i++) {
    const a = computed[i], b = edited[i];
    if (a.key !== b.key || a.case !== b.case || a.case < 0 || a.case >= nCases) return null;
    if (!(a.magnitude !== 0) || !(b.magnitude !== 0)) {
      if (a.magnitude === b.magnitude) continue; // both zero: nothing to scale
      return null; // a load switched on or off changes the case shape
    }
    const l = b.magnitude / a.magnitude;
    const prev = lambda[a.case];
    if (prev === null) lambda[a.case] = l;
    else if (Math.abs(l - prev) > 1e-9 * Math.abs(prev)) return null;
  }
  return lambda.map((l) => l ?? 1);
}

/** The result for loads scaled per case (see loadScaling); self weight and the geometry stay as they are. */
export function scaleResult(d: ResultData, lambda: number[]): ResultData {
  if (lambda.every((l) => l === 1)) return d;
  const sc = (f: CaseFields, l: number): CaseFields => (l === 1 ? f : {
    sL: f.sL.map((v) => v * l), uL: f.uL.map((v) => v * l),
  });
  return {
    ...d,
    base: {
      ...d.base,
      cases: d.base.cases.map((c, i) => {
        const l = lambda[i] ?? 1;
        return { ...c, totalKg: c.totalKg * l, forceN: c.forceN * l, torqueNmm: c.torqueNmm * l, compliance: c.compliance * l * l };
      }),
    },
    nodes: { ...d.nodes, cases: d.nodes.cases.map((f, i) => sc(f, lambda[i] ?? 1)) },
    display: { ...d.display, cases: d.display.cases.map((f, i) => sc(f, lambda[i] ?? 1)) },
    ...(d.refine ? { refine: { ...d.refine, nodes: { ...d.refine.nodes, cases: d.refine.nodes.cases.map((f, i) => sc(f, lambda[i] ?? 1)) } } } : {}),
    reactions: d.reactions.map((r) => ({ G: r.G, L: r.L.map((v, i) => v.map((x) => x * (lambda[i] ?? 1)) as Vec3) })),
    ...(d.nonlinear ? { nonlinear: scaleNonlinear(d.nonlinear, lambda[d.nonlinear.caseIndex] ?? 1) } : {}),
    ...(d.buckling ? {
      buckling: { ...d.buckling, cases: d.buckling.cases.map((c, i) => (c && c.factor !== null ? { ...c, factor: c.factor / (lambda[i] ?? 1) } : c)) },
    } : {}),
  };
}

/** The non-linear result for a case whose load was scaled by l: the same physical states at factors divided by l. */
function scaleNonlinear(nl: NonlinearData, l: number): NonlinearData {
  if (l === 1 || !(l > 0)) return nl;
  return {
    ...nl,
    failFactor: nl.failFactor === null ? null : nl.failFactor / l,
    linearFactor: nl.linearFactor / l,
    bracket: nl.bracket ? [nl.bracket[0] / l, nl.bracket[1] / l] : nl.bracket,
    curve: nl.curve.map((p) => ({ ...p, factor: p.factor / l })),
    steps: nl.steps.map((s) => ({ ...s, factor: s.factor / l })),
  };
}

const zeroCache = new WeakMap<object, { n: Float32Array; d: Float32Array; nu: Float32Array; du: Float32Array }>();

/** zero stress / displacement fields of the size of d (cached per node set) */
function zeros(d: ResultData) {
  let z = zeroCache.get(d.nodes.grid);
  if (!z) {
    const nn = d.nodes.grid.length, nd = d.display.positions.length / 3;
    z = { n: new Float32Array(nn * 6), d: new Float32Array(nd * 6), nu: new Float32Array(nn * 3), du: new Float32Array(nd * 3) };
    zeroCache.set(d.nodes.grid, z);
  }
  return z;
}

/**
 * The result as it looks at a load step of the non-linear analysis: every case shows the step's fields (stress incl.
 * self weight, displacement, plastic strain) at factor 1, without self weight on top. All views and evaluations of the
 * linear result work on it; the refinement box is left out (it belongs to the linear solution).
 */
export function nonlinearStepData(d: ResultData, k: number): ResultData {
  const nl = d.nonlinear!;
  const st = nl.steps[Math.min(Math.max(0, k), nl.steps.length - 1)];
  const z = zeros(d);
  const c0 = d.base.cases[nl.caseIndex];
  const info: CaseInfo = { ...c0, totalKg: c0.totalKg * st.factor, forceN: c0.forceN * st.factor, torqueNmm: c0.torqueNmm * st.factor, hasLoad: true, compliance: 0 };
  const { refine: _r, buckling: _b, nonlinear: _n, ...rest } = d;
  return {
    ...rest,
    base: { ...d.base, selfWeight: false, cases: d.base.cases.map(() => info) },
    nodes: { ...d.nodes, sG: z.n, uG: z.nu, cases: d.base.cases.map(() => ({ sL: st.nodes.s, uL: st.nodes.u })), peeq: st.nodes.peeq },
    display: { ...d.display, sG: z.d, uG: z.du, cases: d.base.cases.map(() => ({ sL: st.display.s, uL: st.display.u })), peeq: st.display.peeq },
    reactions: d.reactions.map((r) => ({ G: [0, 0, 0] as Vec3, L: r.L.map(() => [0, 0, 0] as Vec3) })),
  };
}

/**
 * The buckling mode of case ci as a result to display: displacement = mode (max 1, arbitrary amplitude), no stress.
 * Null without a mode for that case.
 */
export function bucklingModeData(d: ResultData, ci: number): ResultData | null {
  const bk = d.buckling?.cases[ci];
  if (!bk || bk.factor === null || !bk.nodes.length) return null;
  const z = zeros(d);
  const { refine: _r, buckling: _b, nonlinear: _n, ...rest } = d;
  const info: CaseInfo = { ...d.base.cases[ci], hasLoad: true, compliance: 0 };
  return {
    ...rest,
    base: { ...d.base, selfWeight: false, cases: d.base.cases.map(() => info) },
    nodes: { ...d.nodes, sG: z.n, uG: z.nu, cases: d.base.cases.map(() => ({ sL: z.n, uL: bk.nodes })) },
    display: { ...d.display, sG: z.d, uG: z.du, cases: d.base.cases.map(() => ({ sL: z.d, uL: bk.display })) },
    reactions: d.reactions.map((r) => ({ G: [0, 0, 0] as Vec3, L: r.L.map(() => [0, 0, 0] as Vec3) })),
  };
}

