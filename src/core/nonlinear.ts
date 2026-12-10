/**
 * Non-linear analysis: plasticity and large deformations, load stepping up to failure.
 *
 * Element: the voxel hex8 with incompatible modes of hex8.ts, in a Total Lagrangian formulation. At every Gauss point
 *   H = ∂u/∂X (nodes + incompatible modes),  F = I + H,  E = ½(H + Hᵀ + HᵀH)  (small strain: F = I, E = ½(H + Hᵀ))
 *   S = D : (E − Ep)  with J2 (von Mises) plasticity, isotropic piecewise-linear hardening (materials.flowCurve),
 *   radial return; internal forces f_a = Σ w·F·S·∇N_a.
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
import { vcyclePreconditioner, type Level } from './fem';
import { NODE_SIGNS, type Hex8 } from './hex8';
import type { FlowCurve } from './materials';
import type { Vec3 } from './mesh';
import { layerEq, layerStress, vonMises6 } from './tensor';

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
  progress?: (factor: number, step: number) => void;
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
  const elMat = inp.elMat;
  const fixed = L.fixed;
  const geometric = inp.geometric, plastic = inp.plastic;

  // unit-cube gradients at the Gauss points (factor 2 = dξ/dx for edge 1), Gauss point g sits next to corner g
  const gq = 1 / Math.sqrt(3);
  const GR = new Float64Array(8 * 24);
  const GM = new Float64Array(8 * 3);
  for (let g = 0; g < 8; g++) {
    const [xi, eta, zeta] = NODE_SIGNS[g].map((v) => v * gq);
    for (let a = 0; a < 8; a++) {
      const [p, q, r] = NODE_SIGNS[a];
      GR[g * 24 + a * 3] = (p * (1 + q * eta) * (1 + r * zeta)) / 4;
      GR[g * 24 + a * 3 + 1] = ((1 + p * xi) * q * (1 + r * zeta)) / 4;
      GR[g * 24 + a * 3 + 2] = ((1 + p * xi) * (1 + q * eta) * r) / 4;
    }
    GM[g * 3] = -4 * xi; GM[g * 3 + 1] = -4 * eta; GM[g * 3 + 2] = -4 * zeta;
  }
  // extrapolation Gauss points -> corners (as for the linear stresses)
  const s3 = Math.sqrt(3);
  const EX = new Float64Array(64);
  for (let k = 0; k < 8; k++)
    for (let g = 0; g < 8; g++) {
      const [a, b, c] = NODE_SIGNS[k], [p, q, r] = NODE_SIGNS[g];
      EX[k * 8 + g] = ((1 + p * a * s3) * (1 + q * b * s3) * (1 + r * c * s3)) / 8;
    }
  const R = hex.R, KaaInv = hex.KaaInv;
  // full (uncondensed) unit element matrix [Kuu Kuα; Kαu Kαα] (33×33, E = 1, h = 1) for elastic small-strain elements
  const K33 = new Float64Array(33 * 33);
  {
    const lam1 = nu / ((1 + nu) * (1 - 2 * nu)), mu1 = 1 / (2 * (1 + nu));
    const B = new Float64Array(6 * 33);
    for (let g = 0; g < 8; g++) {
      B.fill(0);
      const put = (col: number, gx: number, gy: number, gz: number) => {
        B[col] = gx; B[33 * 3 + col] = gy; B[33 * 5 + col] = gz;
        B[33 + col + 1] = gy; B[33 * 3 + col + 1] = gx; B[33 * 4 + col + 1] = gz;
        B[66 + col + 2] = gz; B[33 * 4 + col + 2] = gy; B[33 * 5 + col + 2] = gx;
      };
      for (let a = 0; a < 8; a++) put(a * 3, GR[g * 24 + a * 3], GR[g * 24 + a * 3 + 1], GR[g * 24 + a * 3 + 2]);
      put(24, GM[g * 3], 0, 0); put(27, 0, GM[g * 3 + 1], 0); put(30, 0, 0, GM[g * 3 + 2]);
      for (let i = 0; i < 33; i++) {
        const tr = B[i] + B[33 + i] + B[66 + i];
        const Db = [
          lam1 * tr + 2 * mu1 * B[i], lam1 * tr + 2 * mu1 * B[33 + i], lam1 * tr + 2 * mu1 * B[66 + i],
          mu1 * B[99 + i], mu1 * B[132 + i], mu1 * B[165 + i],
        ];
        for (let j = 0; j < 33; j++) {
          let v = 0;
          for (let r = 0; r < 6; r++) v += B[r * 33 + j] * Db[r];
          K33[j * 33 + i] += v / 8;
        }
      }
    }
  }

  // material constants
  const nm = inp.mats.length;
  const mE = new Float64Array(nm), mG = new Float64Array(nm), mK = new Float64Array(nm);
  const mY = new Float64Array(nm), mU = new Float64Array(nm), mEU = new Float64Array(nm), mH = new Float64Array(nm);
  inp.mats.forEach((m, i) => {
    mE[i] = m.E; mG[i] = m.E / (2 * (1 + nu)); mK[i] = m.E / (3 * (1 - 2 * nu));
    mY[i] = Math.min(m.curve.yield, m.curve.ultimate); mU[i] = m.curve.ultimate; mEU[i] = Math.max(1e-6, m.curve.epsU);
    mH[i] = (mU[i] - mY[i]) / mEU[i];
  });
  // fill weight of every element: stiffness weight / E ratio
  const elFill = new Float64Array(nEl);
  for (let e = 0; e < nEl; e++) {
    const w = L.elW ? L.elW[e] : 1;
    elFill[e] = inp.elE ? w / inp.elE[e] : w;
  }

  // plastic state of the elements that ever yielded (slots): committed and trial, 8 Gauss points × (6 strain + peeq)
  const slotOf = new Int32Array(nEl).fill(-1);
  let nSlots = 0, cap = 256;
  let epC = new Float64Array(cap * 56), epT = new Float64Array(cap * 56);
  const alloc = (e: number) => {
    if (nSlots === cap) {
      cap *= 2;
      const c2 = new Float64Array(cap * 56); c2.set(epC); epC = c2;
      const t2 = new Float64Array(cap * 56); t2.set(epT); epT = t2;
    }
    epC.fill(0, nSlots * 56, nSlots * 56 + 56);
    epT.fill(0, nSlots * 56, nSlots * 56 + 56);
    slotOf[e] = nSlots;
    return nSlots++;
  };

  // state: x = [u (nDof), α (nA)]
  const u = new Float64Array(nDof);
  const alpha = new Float64Array(nA);
  const fu = new Float64Array(nDof); // nodal internal forces (incl. penalty springs)
  const fa = new Float64Array(nA); // incompatible-mode forces r_α
  const accS = new Float64Array(nN * 6), accP = new Float64Array(nN * 6), accW = new Float64Array(nN);
  /** 1 = some Gauss point of the element is plastic in the current state (set by evaluate) */
  const elPlastic = new Uint8Array(nEl);
  const x33 = new Float64Array(33);

  const ue = new Float64Array(24), al = new Float64Array(9), fe = new Float64Array(24), ra = new Float64Array(9);
  const ve = new Float64Array(24), we = new Float64Array(9);
  const gpS = new Float64Array(48), gpP = new Float64Array(8);
  // Gauss point scratch: H (9, row-major ∂u_i/∂X_J), S (6), unit flow direction n (6), θ, θ̄, peeq
  const W = new Float64Array(26);

  const gatherElement = (e: number, x: Float64Array, xa: Float64Array, outU: Float64Array, outA: Float64Array) => {
    const o8 = e * 8;
    for (let a = 0; a < 8; a++) {
      const n3 = en[o8 + a] * 3;
      outU[a * 3] = x[n3]; outU[a * 3 + 1] = x[n3 + 1]; outU[a * 3 + 2] = x[n3 + 2];
    }
    for (let k = 0; k < 9; k++) outA[k] = xa[e * 9 + k];
  };
  /** gradient of (nodal values v, modes w) at Gauss point g into out[o..o+8], divided by h */
  const gradAt = (g: number, v: Float64Array, w: Float64Array, out: Float64Array, o: number) => {
    const gr = g * 24;
    let h00 = 0, h01 = 0, h02 = 0, h10 = 0, h11 = 0, h12 = 0, h20 = 0, h21 = 0, h22 = 0;
    for (let a = 0; a < 8; a++) {
      const gx = GR[gr + a * 3], gy = GR[gr + a * 3 + 1], gz = GR[gr + a * 3 + 2];
      const vx = v[a * 3], vy = v[a * 3 + 1], vz = v[a * 3 + 2];
      h00 += vx * gx; h01 += vx * gy; h02 += vx * gz;
      h10 += vy * gx; h11 += vy * gy; h12 += vy * gz;
      h20 += vz * gx; h21 += vz * gy; h22 += vz * gz;
    }
    const m0 = GM[g * 3], m1 = GM[g * 3 + 1], m2 = GM[g * 3 + 2];
    h00 += w[0] * m0; h10 += w[1] * m0; h20 += w[2] * m0;
    h01 += w[3] * m1; h11 += w[4] * m1; h21 += w[5] * m1;
    h02 += w[6] * m2; h12 += w[7] * m2; h22 += w[8] * m2;
    const ih = 1 / h;
    out[o] = h00 * ih; out[o + 1] = h01 * ih; out[o + 2] = h02 * ih;
    out[o + 3] = h10 * ih; out[o + 4] = h11 * ih; out[o + 5] = h12 * ih;
    out[o + 6] = h20 * ih; out[o + 7] = h21 * ih; out[o + 8] = h22 * ih;
  };
  /** add c·P·∇N (P row-major 3×3 at P[o..]) to the element forces */
  const scatterGp = (g: number, c: number, P: Float64Array, o: number, f: Float64Array, r: Float64Array) => {
    const gr = g * 24;
    const P00 = P[o], P01 = P[o + 1], P02 = P[o + 2], P10 = P[o + 3], P11 = P[o + 4], P12 = P[o + 5], P20 = P[o + 6], P21 = P[o + 7], P22 = P[o + 8];
    for (let a = 0; a < 8; a++) {
      const gx = GR[gr + a * 3], gy = GR[gr + a * 3 + 1], gz = GR[gr + a * 3 + 2];
      f[a * 3] += c * (P00 * gx + P01 * gy + P02 * gz);
      f[a * 3 + 1] += c * (P10 * gx + P11 * gy + P12 * gz);
      f[a * 3 + 2] += c * (P20 * gx + P21 * gy + P22 * gz);
    }
    const m0 = GM[g * 3], m1 = GM[g * 3 + 1], m2 = GM[g * 3 + 2];
    r[0] += c * P00 * m0; r[1] += c * P10 * m0; r[2] += c * P20 * m0;
    r[3] += c * P01 * m1; r[4] += c * P11 * m1; r[5] += c * P21 * m1;
    r[6] += c * P02 * m2; r[7] += c * P12 * m2; r[8] += c * P22 * m2;
  };

  /**
   * Stress at a Gauss point from W[0..8] = H: S into W[9..14], plastic flow direction / tangent factors into
   * W[15..22] (θ̄ = 0 when elastic), new peeq into W[23]. With `slot` ≥ 0 the committed plastic strain is used;
   * `write` stores the trial state (and allocates a slot for a newly yielding element), returns the slot.
   */
  const material = (e: number, g: number, mi: number, slot: number, write: boolean): number => {
    const h00 = W[0], h01 = W[1], h02 = W[2], h10 = W[3], h11 = W[4], h12 = W[5], h20 = W[6], h21 = W[7], h22 = W[8];
    let e0 = h00, e1 = h11, e2 = h22;
    let e3 = 0.5 * (h01 + h10), e4 = 0.5 * (h12 + h21), e5 = 0.5 * (h20 + h02);
    if (geometric) {
      e0 += 0.5 * (h00 * h00 + h10 * h10 + h20 * h20);
      e1 += 0.5 * (h01 * h01 + h11 * h11 + h21 * h21);
      e2 += 0.5 * (h02 * h02 + h12 * h12 + h22 * h22);
      e3 += 0.5 * (h00 * h01 + h10 * h11 + h20 * h21);
      e4 += 0.5 * (h01 * h02 + h11 * h12 + h21 * h22);
      e5 += 0.5 * (h02 * h00 + h12 * h10 + h22 * h20);
    }
    let pe = 0;
    const co = slot >= 0 ? slot * 56 + g * 7 : -1;
    if (co >= 0) {
      e0 -= epC[co]; e1 -= epC[co + 1]; e2 -= epC[co + 2]; e3 -= epC[co + 3]; e4 -= epC[co + 4]; e5 -= epC[co + 5];
      pe = epC[co + 6];
    }
    const G = mG[mi], G2 = 2 * G, G3 = 3 * G;
    const tr = e0 + e1 + e2, m = tr / 3;
    const p = mK[mi] * tr;
    let s0 = G2 * (e0 - m), s1 = G2 * (e1 - m), s2 = G2 * (e2 - m), s3_ = G2 * e3, s4 = G2 * e4, s5 = G2 * e5;
    W[21] = 1; W[22] = 0; W[23] = pe;
    if (plastic) {
      const ss = s0 * s0 + s1 * s1 + s2 * s2 + 2 * (s3_ * s3_ + s4 * s4 + s5 * s5);
      const q = Math.sqrt(1.5 * ss);
      const epsU = mEU[mi], Hh = mH[mi];
      const sy = pe < epsU ? mY[mi] + Hh * pe : mU[mi];
      const f = q - sy;
      let dp = 0, Hc = pe < epsU ? Hh : 0;
      if (f > 1e-9 * sy) {
        dp = f / (G3 + Hc);
        if (pe < epsU && pe + dp > epsU) { dp = (q - mU[mi]) / G3; Hc = 0; }
      }
      if (dp > 0) {
        const nrm = 1 / Math.sqrt(ss);
        W[15] = s0 * nrm; W[16] = s1 * nrm; W[17] = s2 * nrm; W[18] = s3_ * nrm; W[19] = s4 * nrm; W[20] = s5 * nrm;
        const theta = 1 - (G3 * dp) / q;
        W[21] = theta;
        W[22] = 1 / (1 + Hc / G3) - (1 - theta);
        W[23] = pe + dp;
        if (write && slot < 0) slot = alloc(e);
      }
      if (write && slot >= 0) {
        const to = slot * 56 + g * 7, cc = to;
        let a0 = epC[cc], a1 = epC[cc + 1], a2 = epC[cc + 2], a3 = epC[cc + 3], a4 = epC[cc + 4], a5 = epC[cc + 5];
        if (dp > 0) {
          const k = (1.5 * dp) / q;
          a0 += k * s0; a1 += k * s1; a2 += k * s2; a3 += k * s3_; a4 += k * s4; a5 += k * s5;
        }
        epT[to] = a0; epT[to + 1] = a1; epT[to + 2] = a2; epT[to + 3] = a3; epT[to + 4] = a4; epT[to + 5] = a5;
        epT[to + 6] = pe + dp;
      }
      if (dp > 0) {
        const sc = 1 - (G3 * dp) / q;
        s0 *= sc; s1 *= sc; s2 *= sc; s3_ *= sc; s4 *= sc; s5 *= sc;
      }
    }
    W[9] = s0 + p; W[10] = s1 + p; W[11] = s2 + p; W[12] = s3_; W[13] = s4; W[14] = s5;
    return slot;
  };

  const Pg = new Float64Array(9), dH = new Float64Array(9);
  /** first Piola–Kirchhoff stress P = F S from W into Pg */
  const firstPK = () => {
    const S00 = W[9], S11 = W[10], S22 = W[11], S01 = W[12], S12 = W[13], S20 = W[14];
    Pg[0] = S00; Pg[1] = S01; Pg[2] = S20; Pg[3] = S01; Pg[4] = S11; Pg[5] = S12; Pg[6] = S20; Pg[7] = S12; Pg[8] = S22;
    if (!geometric) return;
    for (let i = 0; i < 3; i++) {
      const a = W[i * 3], b = W[i * 3 + 1], c = W[i * 3 + 2];
      Pg[i * 3] += a * S00 + b * S01 + c * S20;
      Pg[i * 3 + 1] += a * S01 + b * S11 + c * S12;
      Pg[i * 3 + 2] += a * S20 + b * S12 + c * S22;
    }
  };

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
   * Internal forces fu (nodal, with springs) and fa (modes) of the state (u, alpha); writes the trial plastic state.
   * With `out` the Cauchy stress and peeq are extrapolated to the corners and averaged per node into accS / accP.
   */
  function evaluate(out: boolean): void {
    fu.fill(0);
    if (out) { accS.fill(0); accP.fill(0); accW.fill(0); }
    for (let e = 0; e < nEl; e++) {
      gatherElement(e, u, alpha, ue, al);
      const mi = elMat ? elMat[e] : 0;
      const c = (elFill[e] * h * h) / 8;
      let slot = slotOf[e];
      fe.fill(0); ra.fill(0);
      let pl = 0;
      for (let g = 0; g < 8; g++) {
        gradAt(g, ue, al, W, 0);
        slot = material(e, g, mi, slot, true);
        if (W[22] !== 0) pl = 1;
        firstPK();
        scatterGp(g, c, Pg, 0, fe, ra);
        if (out) {
          gpP[g] = W[23];
          const o = g * 6;
          if (geometric) {
            // Cauchy stress σ = P Fᵀ / J
            const F00 = 1 + W[0], F01 = W[1], F02 = W[2], F10 = W[3], F11 = 1 + W[4], F12 = W[5], F20 = W[6], F21 = W[7], F22 = 1 + W[8];
            const J = F00 * (F11 * F22 - F12 * F21) - F01 * (F10 * F22 - F12 * F20) + F02 * (F10 * F21 - F11 * F20);
            const iJ = J > 1e-6 ? 1 / J : 1;
            gpS[o] = (Pg[0] * F00 + Pg[1] * F01 + Pg[2] * F02) * iJ;
            gpS[o + 1] = (Pg[3] * F10 + Pg[4] * F11 + Pg[5] * F12) * iJ;
            gpS[o + 2] = (Pg[6] * F20 + Pg[7] * F21 + Pg[8] * F22) * iJ;
            gpS[o + 3] = (Pg[0] * F10 + Pg[1] * F11 + Pg[2] * F12) * iJ;
            gpS[o + 4] = (Pg[3] * F20 + Pg[4] * F21 + Pg[5] * F22) * iJ;
            gpS[o + 5] = (Pg[6] * F00 + Pg[7] * F01 + Pg[8] * F02) * iJ;
          } else for (let r = 0; r < 6; r++) gpS[o + r] = W[9 + r];
        }
      }
      elPlastic[e] = pl;
      for (let k = 0; k < 9; k++) fa[e * 9 + k] = ra[k];
      const o8 = e * 8;
      for (let a = 0; a < 8; a++) {
        const n = en[o8 + a], n3 = n * 3;
        fu[n3] += fe[a * 3]; fu[n3 + 1] += fe[a * 3 + 1]; fu[n3 + 2] += fe[a * 3 + 2];
        if (!out || (inp.nodeMat && elMat && elMat[e] !== inp.nodeMat[n])) continue;
        const w = inp.elGeom[e];
        accW[n] += w;
        for (let g = 0; g < 8; g++) {
          const x = w * EX[a * 8 + g];
          for (let r = 0; r < 6; r++) accS[n * 6 + r] += x * gpS[g * 6 + r];
          accP[n * 6] += x * gpP[g];
        }
      }
    }
    applyPenalty(u, fu);
  }

  /** Tangent product [yu; ya] = K_t [v; w] at the current state (fixed DOFs: v = 0 assumed, yu = 0). */
  function tangent(v: Float64Array, w: Float64Array, yu: Float64Array, ya: Float64Array): void {
    yu.fill(0);
    for (let e = 0; e < nEl; e++) {
      gatherElement(e, v, w, ve, we);
      const mi = elMat ? elMat[e] : 0;
      if (!geometric && !elPlastic[e]) {
        // elastic small strain: the linear element matrix
        const k = elFill[e] * mE[mi] * h;
        for (let j = 0; j < 24; j++) x33[j] = ve[j];
        for (let j = 0; j < 9; j++) x33[24 + j] = we[j];
        for (let i = 0; i < 33; i++) {
          let t = 0;
          const row = i * 33;
          for (let j = 0; j < 33; j++) t += K33[row + j] * x33[j];
          if (i < 24) fe[i] = k * t; else ya[e * 9 + i - 24] = k * t;
        }
        const o8 = e * 8;
        for (let a = 0; a < 8; a++) {
          const n3 = en[o8 + a] * 3;
          yu[n3] += fe[a * 3]; yu[n3 + 1] += fe[a * 3 + 1]; yu[n3 + 2] += fe[a * 3 + 2];
        }
        continue;
      }
      gatherElement(e, u, alpha, ue, al);
      const G2 = 2 * mG[mi], Kb = mK[mi];
      const c = (elFill[e] * h * h) / 8;
      const slot = slotOf[e];
      fe.fill(0); ra.fill(0);
      for (let g = 0; g < 8; g++) {
        gradAt(g, ue, al, W, 0);
        material(e, g, mi, slot, false);
        gradAt(g, ve, we, dH, 0);
        // δE = sym(Fᵀ δH)
        let d0 = dH[0], d1 = dH[4], d2 = dH[8];
        let d3 = 0.5 * (dH[1] + dH[3]), d4 = 0.5 * (dH[5] + dH[7]), d5 = 0.5 * (dH[6] + dH[2]);
        if (geometric) {
          // (Hᵀ δH)_IJ = H_kI δH_kJ
          const t = (I: number, J: number) => W[I] * dH[J] + W[3 + I] * dH[3 + J] + W[6 + I] * dH[6 + J];
          d0 += t(0, 0); d1 += t(1, 1); d2 += t(2, 2);
          d3 += 0.5 * (t(0, 1) + t(1, 0)); d4 += 0.5 * (t(1, 2) + t(2, 1)); d5 += 0.5 * (t(2, 0) + t(0, 2));
        }
        // δS = K tr I + 2Gθ dev − 2G θ̄ (n:δE) n
        const tr = d0 + d1 + d2, m = tr / 3, th = W[21], tb = W[22];
        const kp = Kb * tr, g2t = G2 * th;
        let S0 = kp + g2t * (d0 - m), S1 = kp + g2t * (d1 - m), S2 = kp + g2t * (d2 - m), S3 = g2t * d3, S4 = g2t * d4, S5 = g2t * d5;
        if (tb !== 0) {
          const nd = G2 * tb * (W[15] * d0 + W[16] * d1 + W[17] * d2 + 2 * (W[18] * d3 + W[19] * d4 + W[20] * d5));
          S0 -= nd * W[15]; S1 -= nd * W[16]; S2 -= nd * W[17]; S3 -= nd * W[18]; S4 -= nd * W[19]; S5 -= nd * W[20];
        }
        // δP = δH S + F δS
        Pg[0] = S0; Pg[1] = S3; Pg[2] = S5; Pg[3] = S3; Pg[4] = S1; Pg[5] = S4; Pg[6] = S5; Pg[7] = S4; Pg[8] = S2;
        if (geometric) {
          const T00 = W[9], T11 = W[10], T22 = W[11], T01 = W[12], T12 = W[13], T20 = W[14];
          for (let i = 0; i < 3; i++) {
            const a = W[i * 3], b = W[i * 3 + 1], cc = W[i * 3 + 2];
            const x = dH[i * 3], y = dH[i * 3 + 1], z = dH[i * 3 + 2];
            Pg[i * 3] += a * S0 + b * S3 + cc * S5 + x * T00 + y * T01 + z * T20;
            Pg[i * 3 + 1] += a * S3 + b * S1 + cc * S4 + x * T01 + y * T11 + z * T12;
            Pg[i * 3 + 2] += a * S5 + b * S4 + cc * S2 + x * T20 + y * T12 + z * T22;
          }
        }
        scatterGp(g, c, Pg, 0, fe, ra);
      }
      for (let k = 0; k < 9; k++) ya[e * 9 + k] = ra[k];
      const o8 = e * 8;
      for (let a = 0; a < 8; a++) {
        const n3 = en[o8 + a] * 3;
        yu[n3] += fe[a * 3]; yu[n3 + 1] += fe[a * 3 + 1]; yu[n3 + 2] += fe[a * 3 + 2];
      }
    }
    applyPenalty(v, yu);
    for (let i = 0; i < nDof; i++) if (fixed[i]) yu[i] = 0;
  }

  // preconditioner: block factorisation of the elastic stiffness (exact condensation of α, one V-cycle)
  const vcyc = vcyclePreconditioner(inp.levels);
  const tU = new Float64Array(nDof);
  function precondition(ru: Float64Array, rA: Float64Array, zu: Float64Array, zA: Float64Array): void {
    tU.set(ru);
    for (let e = 0; e < nEl; e++) {
      for (let j = 0; j < 24; j++) {
        let s = 0;
        for (let k = 0; k < 9; k++) s += R[k * 24 + j] * rA[e * 9 + k];
        ve[j] = s;
      }
      const o8 = e * 8;
      for (let a = 0; a < 8; a++) {
        const n3 = en[o8 + a] * 3;
        tU[n3] += ve[a * 3]; tU[n3 + 1] += ve[a * 3 + 1]; tU[n3 + 2] += ve[a * 3 + 2];
      }
    }
    for (let i = 0; i < nDof; i++) if (fixed[i]) tU[i] = 0;
    vcyc(tU, zu);
    for (let e = 0; e < nEl; e++) {
      const mi = elMat ? elMat[e] : 0;
      const kInv = 1 / (elFill[e] * mE[mi] * h);
      gatherElement(e, zu, rA, ve, we);
      for (let k = 0; k < 9; k++) {
        let s = 0;
        for (let j = 0; j < 24; j++) s += R[k * 24 + j] * ve[j];
        let t = 0;
        for (let j = 0; j < 9; j++) t += KaaInv[k * 9 + j] * we[j];
        zA[e * 9 + k] = s + kInv * t;
      }
    }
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
  // CG work vectors
  const xU = new Float64Array(nDof), xA = new Float64Array(nA);
  const cRU = new Float64Array(nDof), cRA = new Float64Array(nA);
  const zU = new Float64Array(nDof), zA = new Float64Array(nA);
  const pU = new Float64Array(nDof), pA = new Float64Array(nA);
  const qU = new Float64Array(nDof), qA = new Float64Array(nA);
  const u0 = new Float64Array(nDof), a0 = new Float64Array(nA);
  let totalIter = 0, cgTotal = 0;
  /** the last tangent solve stopped at MAX_CG without reaching its tolerance */
  let cgCapped = false;

  /** Preconditioned CG for K_t x = r; false on negative curvature (tangent not positive definite). */
  function solveTangent(eta: number): boolean {
    xU.fill(0); xA.fill(0);
    cRU.set(rU); cRA.set(rA);
    const r0 = Math.sqrt(dot2(cRU, cRU, cRA, cRA));
    precondition(cRU, cRA, zU, zA);
    pU.set(zU); pA.set(zA);
    let rz = dot2(cRU, zU, cRA, zA);
    cgCapped = false;
    for (let it = 0; it < MAX_CG; it++) {
      tangent(pU, pA, qU, qA);
      cgTotal++;
      const pq = dot2(pU, qU, pA, qA);
      if (!(pq > 0)) return false;
      const a = rz / pq;
      for (let i = 0; i < nDof; i++) { xU[i] += a * pU[i]; cRU[i] -= a * qU[i]; }
      for (let i = 0; i < nA; i++) { xA[i] += a * pA[i]; cRA[i] -= a * qA[i]; }
      if (Math.sqrt(dot2(cRU, cRU, cRA, cRA)) <= eta * r0) return true;
      precondition(cRU, cRA, zU, zA);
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
  const commitPlastic = () => epC.set(epT.subarray(0, nSlots * 56));

  /** nodal fields of the current (equilibrium) state and the failure utilisation */
  const stressOut = () => {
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
      if (plastic) { ut = peeq[n] / Math.max(1e-9, mat.curve.epsF); k = 'fracture'; } else { ut = vm / mat.strength; k = 'strength'; }
      if (b && mat.layer) {
        const { sn, tau } = layerStress(s, n * 6, b);
        const ul = layerEq(sn, tau) / mat.layer;
        if (ul > ut) { ut = ul; k = 'layer'; }
      }
      if (ut > util) { util = ut; node = n; kind = k; }
    }
    return { s, peeq, util, node, kind, disp, maxS, maxP };
  };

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
  const done = () => ({ failFactor, failure, failNode, curve, steps, iterations: totalIter, cgIterations: cgTotal, cuts });

  // self weight alone
  if (inp.fG) {
    const r = equilibrate(0);
    const o = r.converged ? stressOut() : null;
    if (!o || o.util >= 1) {
      failFactor = 0; failure = 'ownWeight'; failNode = o?.node ?? -1;
      return done();
    }
    commitPlastic();
    curve.push({ factor: 0, disp: o.disp, maxStress: o.maxS, maxPeeq: o.maxP, util: o.util, iterations: r.iterations });
  } else curve.push({ factor: 0, disp: 0, maxStress: 0, maxPeeq: 0, util: 0, iterations: 0 });
  uC.set(u); aC.set(alpha); uP.set(u); aP.set(alpha);
  let lamP = 0;
  let dl = Math.max(1e-9, inp.firstFactor);
  let lamBad = Infinity, badKind: NLFailure = 'none', badUtil = 0, badNode = -1;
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
      for (let i = 0; i < nA; i++) alpha[i] = aC[i] + r * (aC[i] - aP[i]);
    }
    inp.progress?.(target, step);
    const r = equilibrate(target);
    if (!r.converged) {
      // no equilibrium: the step was too large or the load is beyond a limit point; only when even a small step
      // fails it is the limit (plastic collapse / instability)
      cuts++;
      u.set(uC); alpha.set(aC);
      if (target - lam <= BRACKET * Math.max(lam, 1e-12)) {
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
      u.set(uC); alpha.set(aC);
      if (lamBad - lam <= BRACKET * lamBad) break;
      continue;
    }
    // equilibrium below failure: commit
    uP.set(uC); aP.set(aC); lamP = lam;
    uC.set(u); aC.set(alpha);
    commitPlastic();
    lam = target;
    curve.push({ factor: lam, disp: o.disp, maxStress: o.maxS, maxPeeq: o.maxP, util: o.util, iterations: r.iterations });
    store(lam, o);
    failNode = o.node;
    if (Number.isFinite(lamBad) && lamBad - lam <= BRACKET * lamBad) break;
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
