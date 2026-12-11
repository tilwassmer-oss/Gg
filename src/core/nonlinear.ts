/**
 * Non-linear analysis: plasticity and large deformations, load stepping up to failure.
 *
 * Element: the voxel hex8 with incompatible modes of hex8.ts, in a Total Lagrangian formulation. At every Gauss point
 *   H = ∂u/∂X (nodes + incompatible modes),  F = I + H,  E = ½(H + Hᵀ + HᵀH)  (small strain: F = I, E = ½(H + Hᵀ))
 *   S = D : (E − Ep)  with isotropic piecewise-linear hardening (materials.flowCurve) and a pressure-dependent yield
 *   surface (Raghava paraboloid, r = σ_compression/σ_tension; r = 1: J2/von Mises, radial return). Associated flow
 *   (plastic Poisson ratio (2 − r)/(1 + r)), closed-form return in deviator and pressure with a scalar Newton, and
 *   a symmetric consistent tangent, so the global Newton keeps converging quadratically (a non-associated,
 *   deviatoric flow has an unsymmetric tangent that CG cannot use: linear convergence, failed steps).
 *   Equivalent plastic strain work-conjugate (σ_y Δε_p = σ:Δε^p, the axial plastic strain in uniaxial tension).
 *   Internal forces f_a = Σ w·F·S·∇N_a.
 * Ductile fracture: damage D = Σ Δε_p / (ε_f · f(η)) per node, η = triaxiality, f = materials.fractureStrainFactor
 *   (Rice–Tracey, rising without bound towards the Bao–Wierzbicki cut-off η = −1/3); D ≥ 1 is fracture. Uniaxial tension (η = 1/3): ε_p = ε_f.
 * The additive split of the Green–Lagrange strain is the usual "large rotation, moderate strain" model; it is exact
 * for the small strains up to which printed plastics and metals are used.
 *
 * Global solution: inexact Newton with the consistent (algorithmic) tangent, applied matrix-free element by element,
 * and preconditioned CG. Unknowns are the nodal displacements and the incompatible modes α of every element; the
 * preconditioner is the block factorisation of the elastic stiffness: the static condensation of α (exact, per
 * element) and one multigrid V-cycle of the linear analysis for the condensed displacement system. Negative
 * curvature in CG (tangent not positive: beyond a limit point / buckling) ends the step like a failed equilibrium.
 *
 * Load stepping: the load case is scaled with λ (self weight constant), the step size adapts to the iterations and
 * to the growth of the plastic strain. A step that does not converge (no equilibrium: plastic collapse or
 * instability) or that exceeds a failure criterion is cut in half from the last equilibrium, until the failure
 * load is bracketed within 2 %.
 */
import { vcyclePreconditioner, type Level, type MatvecPool } from './fem';
import type { Hex8 } from './hex8';
import { fractureStrainFactor, type FlowCurve } from './materials';
import type { Vec3 } from './mesh';
import { CACHE_HS, CACHE_PL, EP_SLOT, nlContext, OP_COND_GATHER, OP_COND_SCATTER, OP_EVAL, OP_EVAL_OUT, OP_TANGENT, type NLArrays, type NLParams } from './nlkernels';
import { equivalentStress, layerEq, layerStress, vonMises6 } from './tensor';

export interface NLMaterial {
  /** Young's modulus, MPa */
  E: number;
  curve: FlowCurve;
  /** strength used without plasticity (tensile strength), MPa */
  strength: number;
  /** characteristic strength across the layers, MPa (null: not printed / no layer check) */
  layer: number | null;
}

export interface NLInput {
  /** elastic multigrid hierarchy (levels[0] = model), with supports and penalty springs */
  levels: Level[];
  hex: Hex8;
  nu: number;
  mats: NLMaterial[];
  /** material per element (index into mats), null = all mats[0] */
  elMat: Uint8Array | null;
  /** E of each element's material relative to the reference E of the hierarchy (null = all 1) */
  elE: Float64Array | null;
  /** weight of each element for the nodal averaging (fill fraction) */
  elGeom: Float64Array;
  /** material each node is evaluated with (multi-material) */
  nodeMat?: Uint8Array;
  /** reference modulus of the hierarchy (Ke = E·h·K1·elW) */
  E: number;
  /** self weight (constant) and the load case that is scaled with λ */
  fG: Float64Array | null;
  fL: Float64Array;
  plastic: boolean;
  geometric: boolean;
  /** nodes where failure is checked (not at singular clamp rims / point loads) */
  candidate: Uint8Array;
  printDir: Vec3 | null;
  /** load factor of the first step (e.g. 0.7 × linear first-yield factor) */
  firstFactor: number;
  /** stop (no failure found) above this load factor */
  maxFactor: number;
  /** smoothing etc. of the averaged nodal fields (6 per node), in place – as for the linear stresses */
  postNodal: (s: Float64Array) => Float64Array;
  /** relative residual of an equilibrium (default 5e-4) */
  tol?: number;
  /** relative width to which the failure load is bracketed (default BRACKET = 2 %; review P4b: 5 % in fast mode) */
  bracket?: number;
  /** at the start of each load step: factor tried, step, last equilibrium point, step cuts so far */
  progress?: (factor: number, step: number, last?: NLPoint, cuts?: number) => void;
  /** every Newton iteration: iteration in the step and relative residual ‖R‖/‖F‖ (progress display) */
  onNewton?: (it: number, rel: number) => void;
  /** optional profile: accumulated milliseconds per part of the solver (for measurements) */
  prof?: Record<string, number>;
  /** threads for the element loops (review P1); without it everything runs on this thread */
  pool?: MatvecPool;
}

export type NLFailure = 'fracture' | 'strength' | 'layer' | 'collapse' | 'none' | 'ownWeight';

export interface NLStep {
  factor: number;
  /** nodal displacement (3), Cauchy stress (6) and equivalent plastic strain (1) */
  u: Float32Array;
  s: Float32Array;
  peeq: Float32Array;
}

export interface NLPoint {
  factor: number;
  /** max displacement, max von Mises, max equivalent plastic strain over the evaluated nodes */
  disp: number;
  maxStress: number;
  maxPeeq: number;
  /** highest utilisation of the failure criterion (1 = failure) */
  util: number;
  iterations: number;
}

export interface NLResult {
  /** load factor at failure (null: none found up to maxFactor) */
  failFactor: number | null;
  failure: NLFailure;
  /** node where the failure criterion is reached first */
  failNode: number;
  curve: NLPoint[];
  steps: NLStep[];
  /** Newton iterations and tangent products (CG iterations) */
  iterations: number;
  cgIterations: number;
  /** load steps without equilibrium (cut) */
  cuts: number;
  /** the failure load lies between these load factors (last equilibrium, first failed step); null without failure */
  bracket: [number, number] | null;
}

/** relative bracket of the failure load */
const BRACKET = 0.02;
const MAX_STEPS = 150;
const MAX_NEWTON = 25;
const STALL = 6;
const MAX_CG = 400;
const MAX_STORE = 8;

export function runNonlinear(inp: NLInput): NLResult {
  const L = inp.levels[0];
  const { hex, nu } = inp;
  const nEl = L.nEl, nN = L.nNodes, nDof = nN * 3, nA = nEl * 9;
  const h = L.h;
  const en = L.elNodes;
  const tol = inp.tol ?? 5e-4;
  const bracket = inp.bracket ?? BRACKET;
  const elMat = inp.elMat;
  const fixed = L.fixed;
  const geometric = inp.geometric, plastic = inp.plastic;
  const prof = inp.prof;
  const tick = (k: string, t0: number) => { if (prof) prof[k] = (prof[k] ?? 0) + performance.now() - t0; };

  // material constants
  const nm = inp.mats.length;
  const mE = new Float64Array(nm), mG = new Float64Array(nm), mK = new Float64Array(nm);
  const mY = new Float64Array(nm), mU = new Float64Array(nm), mEU = new Float64Array(nm), mH = new Float64Array(nm), mR = new Float64Array(nm);
  inp.mats.forEach((m, i) => {
    mE[i] = m.E; mG[i] = m.E / (2 * (1 + nu)); mK[i] = m.E / (3 * (1 - 2 * nu));
    mY[i] = Math.min(m.curve.yield, m.curve.ultimate); mU[i] = m.curve.ultimate; mEU[i] = Math.max(1e-6, m.curve.epsU);
    mH[i] = (mU[i] - mY[i]) / mEU[i];
    mR[i] = Math.max(1, m.curve.ratio ?? 1);
  });
  // fill weight of every element: stiffness weight / E ratio
  const elFill = new Float64Array(nEl);
  for (let e = 0; e < nEl; e++) {
    const w = L.elW ? L.elW[e] : 1;
    elFill[e] = inp.elE ? w / inp.elE[e] : w;
  }

  // arrays of the element loops (nlkernels.ts), shared with the pool's threads when there is one; the plastic state
  // is kept for the elements that ever yielded (slots)
  const pool = inp.pool?.loops && inp.pool.share ? inp.pool : null;
  const sh = <T extends Int32Array | Float64Array | Float32Array | Uint8Array>(a: T): T => (pool ? pool.share!(a) : a);
  const f64 = (n: number) => sh(new Float64Array(n));
  // CG work vectors
  const xU = new Float64Array(nDof), xA = new Float64Array(nA);
  const cRU = new Float64Array(nDof), cRA = f64(nA);
  const zU = f64(nDof), zA = f64(nA);
  const pU = f64(nDof), pA = f64(nA);
  const qU = f64(nDof), qA = f64(nA);
  const tU = f64(nDof);
  let cap = 256;
  const A: NLArrays = {
    en: sh(en), elFill: sh(elFill), elMat: elMat && sh(elMat), elGeom: sh(inp.elGeom), nodeMat: inp.nodeMat ? sh(inp.nodeMat) : null,
    slotOf: sh(new Int32Array(nEl).fill(-1)), slotCtl: sh(Int32Array.of(0, cap)),
    epC: f64(cap * EP_SLOT), epT: f64(cap * EP_SLOT), cPl: f64(cap * CACHE_PL),
    cHS: geometric ? sh(new Float32Array(nEl * CACHE_HS)) : null,
    u: f64(nDof), alpha: f64(nA), fu: f64(nDof), fa: f64(nA), elPlastic: sh(new Uint8Array(nEl)),
    accS: f64(nN * 6), accP: f64(nN * 6), accW: f64(nN),
    v: pU, w: pA, yu: qU, ya: qA,
    rA: cRA, tU, zu: zU, zA,
  };
  const params: NLParams = { h, nu, geometric, plastic, mE, mG, mK, mY, mU, mEU, mH, mR, R: hex.R, KaaInv: hex.KaaInv };
  const runner = pool?.loops!(L, { kind: 'nl', arrays: A, params }) ?? null;
  const ctx = runner ? null : nlContext(A, params);
  const loop = (op: number) => (runner ? runner.run(op) : ctx!.run(op, 0, nEl));
  const { u, alpha, fu, fa, accS, accP, accW } = A;
  /** more slots were handed out than there is room for: grow (the evaluation is then repeated) */
  const growSlots = () => {
    const need = A.slotCtl[0];
    while (cap < need) cap *= 2;
    const grow = (a: Float64Array, per: number) => { const b = f64(cap * per); b.set(a); return b; };
    A.epC = grow(A.epC, EP_SLOT); A.epT = grow(A.epT, EP_SLOT); A.cPl = grow(A.cPl, CACHE_PL);
    runner?.update({ epC: A.epC, epT: A.epT, cPl: A.cPl });
    A.slotCtl[1] = cap;
  };
  /** the Gauss point cache belongs to the current (u, α): false after u or α changed without an evaluation */
  let cacheOk = false;

  const applyPenalty = (x: Float64Array, y: Float64Array) => {
    const { penNode, penS } = L;
    for (let i = 0; i < penNode.length; i++) {
      const n3 = penNode[i] * 3, o = i * 6;
      const x0 = x[n3], x1 = x[n3 + 1], x2 = x[n3 + 2];
      y[n3] += penS[o] * x0 + penS[o + 3] * x1 + penS[o + 5] * x2;
      y[n3 + 1] += penS[o + 3] * x0 + penS[o + 1] * x1 + penS[o + 4] * x2;
      y[n3 + 2] += penS[o + 5] * x0 + penS[o + 4] * x1 + penS[o + 2] * x2;
    }
  };

  /**
   * Internal forces fu (nodal, with springs) and fa (modes) of the state (u, alpha); writes the trial plastic state
   * and the Gauss point cache. With `out` the Cauchy stress and peeq are extrapolated to the corners and averaged per
   * node into accS / accP.
   */
  function evaluate(out: boolean): void {
    const t0 = prof ? performance.now() : 0;
    for (;;) {
      fu.fill(0);
      if (out) { accS.fill(0); accP.fill(0); accW.fill(0); }
      loop(out ? OP_EVAL_OUT : OP_EVAL);
      if (A.slotCtl[0] <= A.slotCtl[1]) break;
      growSlots();
    }
    applyPenalty(u, fu);
    cacheOk = true;
    tick(out ? 'evaluateOut' : 'evaluate', t0);
  }

  /** Tangent product [qU; qA] = K_t [pU; pA] at the last evaluated state (fixed DOFs: pU = 0 assumed, qU = 0). */
  function tangent(): void {
    if (!cacheOk) throw new Error('nonlinear: tangent of a state that was not evaluated');
    const t0 = prof ? performance.now() : 0;
    qU.fill(0);
    loop(OP_TANGENT);
    applyPenalty(pU, qU);
    for (let i = 0; i < nDof; i++) if (fixed[i]) qU[i] = 0;
    tick('tangent', t0);
  }

  // preconditioner: block factorisation of the elastic stiffness (exact condensation of α, one V-cycle)
  const vcyc = vcyclePreconditioner(inp.levels);
  /** [zU; zA] ≈ K⁻¹ [cRU; cRA] */
  function precondition(): void {
    let t0 = prof ? performance.now() : 0;
    tU.set(cRU);
    loop(OP_COND_SCATTER);
    for (let i = 0; i < nDof; i++) if (fixed[i]) tU[i] = 0;
    tick('condense', t0);
    t0 = prof ? performance.now() : 0;
    vcyc(tU, zU);
    tick('vcycle', t0);
    t0 = prof ? performance.now() : 0;
    loop(OP_COND_GATHER);
    tick('condense', t0);
  }

  const fext = new Float64Array(nDof);
  const rU = new Float64Array(nDof), rA = new Float64Array(nA);
  const dot2 = (a: Float64Array, b: Float64Array, c: Float64Array, d: Float64Array) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    for (let i = 0; i < c.length; i++) s += c[i] * d[i];
    return s;
  };
  /** residual of the current state into rU, rA; returns its norm */
  const residual = () => {
    evaluate(false);
    for (let i = 0; i < nDof; i++) rU[i] = fixed[i] ? 0 : fext[i] - fu[i];
    for (let i = 0; i < nA; i++) rA[i] = -fa[i];
    return Math.sqrt(dot2(rU, rU, rA, rA));
  };
  const u0 = new Float64Array(nDof), a0 = new Float64Array(nA);
  let totalIter = 0, cgTotal = 0;
  /** the last tangent solve stopped at MAX_CG without reaching its tolerance */
  let cgCapped = false;

  /** Preconditioned CG for K_t x = r; false on negative curvature (tangent not positive definite). */
  function solveTangent(eta: number): boolean {
    const t0 = prof ? performance.now() : 0;
    try {
      return cgLoop(eta);
    } finally {
      tick('solveTangent', t0);
    }
  }
  function cgLoop(eta: number): boolean {
    xU.fill(0); xA.fill(0);
    cRU.set(rU); cRA.set(rA);
    const r0 = Math.sqrt(dot2(cRU, cRU, cRA, cRA));
    precondition();
    pU.set(zU); pA.set(zA);
    let rz = dot2(cRU, zU, cRA, zA);
    cgCapped = false;
    for (let it = 0; it < MAX_CG; it++) {
      tangent();
      cgTotal++;
      const pq = dot2(pU, qU, pA, qA);
      if (!(pq > 0)) return false;
      const a = rz / pq;
      for (let i = 0; i < nDof; i++) { xU[i] += a * pU[i]; cRU[i] -= a * qU[i]; }
      for (let i = 0; i < nA; i++) { xA[i] += a * pA[i]; cRA[i] -= a * qA[i]; }
      if (Math.sqrt(dot2(cRU, cRU, cRA, cRA)) <= eta * r0) return true;
      precondition();
      const rzN = dot2(cRU, zU, cRA, zA);
      const b = rzN / rz;
      rz = rzN;
      for (let i = 0; i < nDof; i++) pU[i] = zU[i] + b * pU[i];
      for (let i = 0; i < nA; i++) pA[i] = zA[i] + b * pA[i];
    }
    cgCapped = true;
    return true;
  }

  /** Newton iterations for load factor lam from the current state. */
  function equilibrate(lam: number): { converged: boolean; iterations: number } {
    for (let i = 0; i < nDof; i++) fext[i] = (inp.fG ? inp.fG[i] : 0) + lam * inp.fL[i];
    let fr = 0;
    for (let i = 0; i < nDof; i++) if (!fixed[i]) fr += fext[i] * fext[i];
    const fref = Math.max(Math.sqrt(fr), 1e-12);
    let rn = residual();
    let dxRel = Infinity;
    // stall detection: beyond the limit load there is no equilibrium and Newton only wanders; give up when the best
    // residual has not halved over STALL iterations (the step is then cut)
    let bestRn = rn, bestIt = 0, capped = 0;
    for (let it = 1; it <= MAX_NEWTON; it++) {
      totalIter++;
      inp.onNewton?.(it, rn / fref);
      if (!Number.isFinite(rn)) return { converged: false, iterations: it };
      if (rn < 0.5 * bestRn) { bestRn = rn; bestIt = it; }
      else if (it - bestIt > STALL || capped >= 2) return { converged: false, iterations: it };
      // converged: small residual and (after a correction) a small last displacement change; slender parts have
      // large displacement errors at small residuals, so both are checked
      if (rn / fref < tol && (it > 1 ? dxRel < 1e-3 : rn / fref < 0.1 * tol)) return { converged: true, iterations: it };
      if (!solveTangent(Math.min(0.05, Math.max(1e-3, 0.1 * (rn / fref))))) return { converged: false, iterations: it };
      // energy line search along x (the residual norm is no merit function for slender parts: there the membrane
      // forces of a good bending step dominate it): look for s with xᵀ r(u + s x) ≈ 0
      u0.set(u); a0.set(alpha);
      const g0 = dot2(xU, rU, xA, rA);
      const at = (sv: number) => {
        for (let i = 0; i < nDof; i++) u[i] = u0[i] + sv * xU[i];
        for (let i = 0; i < nA; i++) alpha[i] = a0[i] + sv * xA[i];
        const r = residual();
        return { r, g: Number.isFinite(r) ? dot2(xU, rU, xA, rA) : NaN };
      };
      let s = 1, cur = at(1);
      let lo = 0, glo = g0;
      for (let ls = 0; ls < 4 && g0 > 0; ls++) {
        if (!Number.isFinite(cur.g)) { s *= 0.25; cur = at(s); continue; }
        if (Math.abs(cur.g) <= 0.8 * g0 || cur.g > 0) break; // nearly stationary, or still downhill at the full step
        // overshoot (sign change): regula falsi between lo and s
        const sn = lo + ((s - lo) * glo) / (glo - cur.g);
        s = Math.min(Math.max(sn, lo + 0.1 * (s - lo)), lo + 0.9 * (s - lo));
        const nxt = at(s);
        if (nxt.g > 0) { lo = s; glo = nxt.g; }
        cur = nxt;
      }
      const best = cur.r;
      if (!Number.isFinite(best) || best > 1e6 * Math.max(rn, tol * fref)) return { converged: false, iterations: it };
      const bestS = s;
      let dx = 0, ux = 0;
      for (let i = 0; i < nDof; i++) { dx = Math.max(dx, Math.abs(bestS * xU[i])); ux = Math.max(ux, Math.abs(u[i])); }
      dxRel = ux > 0 ? dx / ux : 0;
      rn = best;
      // inexact solves that do not even halve the residual: the tangent is (nearly) singular, as at the limit load
      capped = cgCapped && rn >= 0.5 * bestRn ? capped + 1 : 0;
    }
    return { converged: rn / fref < tol && dxRel < 1e-3, iterations: MAX_NEWTON };
  }

  // committed state
  const uC = new Float64Array(nDof), aC = new Float64Array(nA);
  const uP = new Float64Array(nDof), aP = new Float64Array(nA);
  const commitPlastic = () => A.epC.set(A.epT.subarray(0, Math.min(A.slotCtl[0], cap) * EP_SLOT));

  /** nodal fields of the current (equilibrium) state and the failure utilisation */
  const stressOut = () => {
    const t0 = prof ? performance.now() : 0;
    try {
      return stressOutImpl();
    } finally {
      tick('stressOut', t0);
    }
  };
  const stressOutImpl = () => {
    evaluate(true);
    for (let n = 0; n < nN; n++) {
      const w = accW[n] > 0 ? 1 / accW[n] : 0;
      for (let r = 0; r < 6; r++) accS[n * 6 + r] *= w;
      accP[n * 6] *= w;
    }
    const s = Float64Array.from(inp.postNodal(accS));
    const pq = inp.postNodal(accP);
    const peeq = new Float64Array(nN);
    for (let n = 0; n < nN; n++) peeq[n] = Math.max(0, pq[n * 6]);
    // ductile damage: plastic strain increments since the last equilibrium weighted with the fracture strain of the
    // current stress state (compression does not tear the material), summed over the load history
    const dmg = new Float64Array(nN);
    let util = 0, node = -1, disp = 0, maxS = 0, maxP = 0, kind: NLFailure = 'none';
    const b = inp.printDir;
    for (let n = 0; n < nN; n++) {
      if (!inp.candidate[n]) continue;
      const mat = inp.mats[inp.nodeMat ? inp.nodeMat[n] : 0];
      const vm = vonMises6(s, n * 6);
      const d = Math.hypot(u[n * 3], u[n * 3 + 1], u[n * 3 + 2]);
      if (d > disp) disp = d;
      if (vm > maxS) maxS = vm;
      if (peeq[n] > maxP) maxP = peeq[n];
      let ut: number, k: NLFailure;
      if (plastic) {
        const o6 = n * 6;
        const eta = vm > 1e-9 ? (s[o6] + s[o6 + 1] + s[o6 + 2]) / (3 * vm) : 0;
        const inc = Math.max(0, peeq[n] - peeqC[n]);
        dmg[n] = dmgC[n] + inc / (Math.max(1e-9, mat.curve.epsF) * fractureStrainFactor(eta));
        ut = dmg[n];
        k = 'fracture';
      } else { ut = equivalentStress(s, n * 6, mat.curve.ratio ?? 1) / mat.strength; k = 'strength'; }
      if (b && mat.layer) {
        const { sn, tau } = layerStress(s, n * 6, b);
        const ul = layerEq(sn, tau) / mat.layer;
        if (ul > ut) { ut = ul; k = 'layer'; }
      }
      if (ut > util) { util = ut; node = n; kind = k; }
    }
    return { s, peeq, dmg, util, node, kind, disp, maxS, maxP };
  };
  /** damage and nodal plastic strain of the last equilibrium */
  const dmgC = new Float64Array(nN), peeqC = new Float64Array(nN);
  const commitDamage = (o: { peeq: Float64Array; dmg: Float64Array }) => { dmgC.set(o.dmg); peeqC.set(o.peeq); };

  const curve: NLPoint[] = [];
  const steps: NLStep[] = [];
  const store = (factor: number, o: ReturnType<typeof stressOut>) => {
    steps.push({ factor, u: Float32Array.from(u), s: Float32Array.from(o.s), peeq: Float32Array.from(o.peeq) });
    if (steps.length > MAX_STORE) {
      // thin out: keep the first, every second one and the last
      const keep = steps.filter((_, i) => i === 0 || i === steps.length - 1 || i % 2 === 0);
      steps.length = 0;
      steps.push(...keep);
    }
  };

  let lam = 0;
  let cuts = 0;
  let failNode = -1;
  let failure: NLFailure = 'none';
  let failFactor: number | null = null;
  let lamBad = Infinity;
  const done = (): NLResult => ({
    failFactor, failure, failNode, curve, steps, iterations: totalIter, cgIterations: cgTotal, cuts,
    bracket: failFactor !== null && failure !== 'ownWeight' && Number.isFinite(lamBad) ? [lam, lamBad] : null,
  });

  // self weight alone
  if (inp.fG) {
    const r = equilibrate(0);
    const o = r.converged ? stressOut() : null;
    if (!o || o.util >= 1) {
      failFactor = 0; failure = 'ownWeight'; failNode = o?.node ?? -1;
      return done();
    }
    commitPlastic();
    commitDamage(o);
    curve.push({ factor: 0, disp: o.disp, maxStress: o.maxS, maxPeeq: o.maxP, util: o.util, iterations: r.iterations });
  } else curve.push({ factor: 0, disp: 0, maxStress: 0, maxPeeq: 0, util: 0, iterations: 0 });
  uC.set(u); aC.set(alpha); uP.set(u); aP.set(alpha);
  let lamP = 0;
  let dl = Math.max(1e-9, inp.firstFactor);
  let badKind: NLFailure = 'none', badUtil = 0, badNode = -1;
  let lastUtil = curve[0].util;
  for (let step = 0; step < MAX_STEPS; step++) {
    let target = lam + dl;
    if (Number.isFinite(lamBad)) target = Math.min(target, 0.5 * (lam + lamBad));
    if (target > inp.maxFactor) target = inp.maxFactor;
    if (!(target > lam)) break;
    // predictor: extrapolate the last increment (small strain); with large deformations an extrapolated rotation
    // stretches the part, there the first Newton step from the last equilibrium is the (tangent) predictor
    if (lam > lamP && !geometric) {
      const r = (target - lam) / (lam - lamP);
      for (let i = 0; i < nDof; i++) u[i] = uC[i] + r * (uC[i] - uP[i]);
      cacheOk = false;
      for (let i = 0; i < nA; i++) alpha[i] = aC[i] + r * (aC[i] - aP[i]);
    }
    inp.progress?.(target, step, curve[curve.length - 1], cuts);
    const r = equilibrate(target);
    if (!r.converged) {
      // no equilibrium: the step was too large or the load is beyond a limit point; only when even a small step
      // fails it is the limit (plastic collapse / instability)
      cuts++;
      u.set(uC); alpha.set(aC); cacheOk = false;
      if (target - lam <= bracket * Math.max(lam, 1e-12)) {
        if (target < lamBad) { lamBad = target; badKind = 'collapse'; badUtil = 0; badNode = -1; }
        break;
      }
      dl = 0.25 * (target - lam);
      continue;
    }
    const o = stressOut();
    if (o.util >= 1) {
      // failure criterion exceeded: bracket the failure load
      if (target < lamBad) { lamBad = target; badKind = o.kind; badUtil = o.util; badNode = o.node; }
      u.set(uC); alpha.set(aC); cacheOk = false;
      if (lamBad - lam <= bracket * lamBad) break;
      continue;
    }
    // equilibrium below failure: commit
    uP.set(uC); aP.set(aC); lamP = lam;
    uC.set(u); aC.set(alpha);
    commitPlastic();
    commitDamage(o);
    lam = target;
    curve.push({ factor: lam, disp: o.disp, maxStress: o.maxS, maxPeeq: o.maxP, util: o.util, iterations: r.iterations });
    store(lam, o);
    failNode = o.node;
    if (Number.isFinite(lamBad) && lamBad - lam <= bracket * lamBad) break;
    if (lam >= inp.maxFactor) break;
    // step size: few Newton iterations / slow growth of the failure criterion -> larger steps
    const growth = o.util - lastUtil;
    lastUtil = o.util;
    let f = r.iterations <= 4 ? 1.6 : r.iterations <= 8 ? 1.15 : 0.6;
    if (growth > 0.15) f = Math.min(f, 0.15 / growth);
    dl = Math.max(dl * Math.max(0.25, f), 1e-3 * lam);
  }
  if (Number.isFinite(lamBad)) {
    failure = badKind;
    // failure criterion: interpolate between the last equilibrium and the failed step; collapse: last equilibrium
    if (badKind !== 'collapse' && badUtil > lastUtil) {
      failFactor = Math.min(lamBad, Math.max(lam, lam + ((lamBad - lam) * (1 - lastUtil)) / (badUtil - lastUtil)));
      failNode = badNode;
    } else failFactor = lam;
  }
  return done();
}
