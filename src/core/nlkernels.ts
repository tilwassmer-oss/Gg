/**
 * Element loops of the non-linear solver (nonlinear.ts) and of the buckling analysis (buckling.ts) as plain
 * functions over an element range [a, b) and a set of typed arrays (review P1/P2). The same code runs on the
 * analysis worker and, with the arrays in SharedArrayBuffers, on the helper threads of the solver pool
 * (worker/pool.ts), which split the range in layer blocks like the linear K·x (core/parallel.ts).
 *
 * Gauss point cache (review P2): evaluate() stores, per element and Gauss point, the displacement gradient H and the
 * second Piola–Kirchhoff stress S (large deformations) and, for elements that ever yielded, the flow direction n and
 * the tangent factors θ, θ̄. The tangent product then only applies δH → δE → δS → δP, instead of recomputing the
 * state and the return mapping in every CG iteration (cf. Davydov et al. 2020, Schussnig et al. 2025 on caching in
 * matrix-free finite-strain tangents). H and S are kept in Float32: the tangent only needs to be a good, symmetric
 * approximation (CG tolerance ≥ 1e-3); the residual is always computed in Float64.
 */
import { NODE_SIGNS } from './hex8';

/** element loops; the numbers are the commands of the pool */
export const OP_EVAL = 0, OP_EVAL_OUT = 1, OP_TANGENT = 2, OP_COND_SCATTER = 3, OP_COND_GATHER = 4, OP_NEGKS = 5;

/** values per element of the H/S cache and per slot of the plastic tangent data */
export const CACHE_HS = 8 * 15, CACHE_PL = 8 * 8, EP_SLOT = 56;

/** Arrays of the non-linear element loops; shared between the threads when the solver runs in parallel. */
export interface NLArrays {
  en: Int32Array;
  /** fill weight of every element (stiffness weight / E ratio) */
  elFill: Float64Array;
  elMat: Uint8Array | null;
  /** nodal averaging: weight per element, material per node */
  elGeom: Float64Array;
  nodeMat: Uint8Array | null;
  /** plastic slot of every element (−1: never yielded) */
  slotOf: Int32Array;
  /** [slots handed out, capacity]; a slot beyond the capacity is handed out but not written (see nonlinear.ts) */
  slotCtl: Int32Array;
  /** committed and trial plastic state, EP_SLOT per slot: 8 Gauss points × (6 plastic strain + peeq) */
  epC: Float64Array;
  epT: Float64Array;
  /** CACHE_PL per slot: 8 Gauss points × (n (6), θ, θ̄) of the last evaluate */
  cPl: Float64Array;
  /** CACHE_HS per element: 8 Gauss points × (H (9), S (6)) of the last evaluate; null without large deformations */
  cHS: Float32Array | null;
  /** state and its forces */
  u: Float64Array;
  alpha: Float64Array;
  fu: Float64Array;
  fa: Float64Array;
  /** 1 = some Gauss point of the element is plastic in the last evaluated state */
  elPlastic: Uint8Array;
  /** nodal averaging of the Cauchy stress (6) and peeq (in [0] of 6) */
  accS: Float64Array;
  accP: Float64Array;
  accW: Float64Array;
  /** tangent product [yu; ya] = K_t [v; w] */
  v: Float64Array;
  w: Float64Array;
  yu: Float64Array;
  ya: Float64Array;
  /** preconditioner: tU = Σ Rᵀ rA (scatter); zA = R zu + KaaInv rA / k (gather) */
  rA: Float64Array;
  tU: Float64Array;
  zu: Float64Array;
  zA: Float64Array;
}

/** Constants of the non-linear element loops (small, copied to every thread). */
export interface NLParams {
  h: number;
  nu: number;
  geometric: boolean;
  plastic: boolean;
  /** per material: E, G, K, initial yield, ultimate stress, strain at ultimate, hardening modulus */
  mE: Float64Array;
  mG: Float64Array;
  mK: Float64Array;
  mY: Float64Array;
  mU: Float64Array;
  mEU: Float64Array;
  mH: Float64Array;
  /** compressive / tensile yield ratio r of the paraboloid criterion (1: von Mises), see tensor.equivalentStress */
  mR: Float64Array;
  /** incompatible modes of hex8.ts */
  R: Float64Array;
  KaaInv: Float64Array;
}

/** Arrays of −K_σ x in the buckling analysis. */
export interface BKArrays {
  en: Int32Array;
  /** element-centre stress × (−h · fill weight), 6 per element */
  sw: Float64Array;
  x: Float64Array;
  y: Float64Array;
}

/** A thread's view of a job: runs one element loop over [a, b). */
export interface LoopContext {
  run(op: number, a: number, b: number): void;
}

/** Element loops handed to the solver pool (MatvecPool.loops). */
export type LoopJob = { kind: 'nl'; arrays: NLArrays; params: NLParams } | { kind: 'bk'; arrays: BKArrays };

/** The job on the pool: one element loop over all elements, split over the threads. */
export interface LoopRunner {
  run(op: number): void;
  /** some arrays of the job were replaced (e.g. grown): hand the new ones to the threads */
  update(arrays: Partial<NLArrays>): void;
}

/** The context of a job on one thread. */
export function loopContext(job: LoopJob): LoopContext {
  return job.kind === 'nl' ? nlContext(job.arrays, job.params) : bkContext(job.arrays);
}

/** unit-cube gradients at the Gauss points (GR: 8 × 8 nodes × 3, GM: incompatible modes 8 × 3) and the extrapolation */
function tables() {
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
  const s3 = Math.sqrt(3);
  const EX = new Float64Array(64);
  for (let k = 0; k < 8; k++)
    for (let g = 0; g < 8; g++) {
      const [a, b, c] = NODE_SIGNS[k], [p, q, r] = NODE_SIGNS[g];
      EX[k * 8 + g] = ((1 + p * a * s3) * (1 + q * b * s3) * (1 + r * c * s3)) / 8;
    }
  return { GR, GM, EX };
}

/** full (uncondensed) unit element matrix [Kuu Kuα; Kαu Kαα] (33×33, E = 1, h = 1) */
export function unitK33(nu: number): Float64Array {
  const { GR, GM } = tables();
  const K33 = new Float64Array(33 * 33);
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
  return K33;
}

/** out[i] = Σ_j M[i·n + j] in[j] for a constant m×n matrix, unrolled with the entries as constants (CSP: a loop) */
type Small = (inp: Float64Array, out: Float64Array) => void;
function smallMatvec(M: Float64Array, m: number, n: number): Small {
  try {
    const lines: string[] = [];
    for (let j = 0; j < n; j++) lines.push(`const x${j} = inp[${j}];`);
    for (let i = 0; i < m; i++) {
      const t: string[] = [];
      for (let j = 0; j < n; j++) {
        const v = M[i * n + j];
        if (v !== 0) t.push(`${v.toPrecision(17)} * x${j}`);
      }
      lines.push(`out[${i}] = ${t.join(' + ') || '0'};`);
    }
    return new Function('inp', 'out', lines.join('\n')) as Small;
  } catch {
    return (inp, out) => {
      for (let i = 0; i < m; i++) {
        let s = 0;
        for (let j = 0; j < n; j++) s += M[i * n + j] * inp[j];
        out[i] = s;
      }
    };
  }
}

const k33Cache = new Map<number, Float64Array>();

/** The element loops of the non-linear solver for one thread. */
export function nlContext(A: NLArrays, P: NLParams): LoopContext {
  const { GR, GM, EX } = tables();
  const { h, geometric, plastic, mE, mG, mK, mY, mU, mEU, mH, mR } = P;
  const en = A.en, elFill = A.elFill, elMat = A.elMat;
  let K33 = k33Cache.get(P.nu);
  if (!K33) { K33 = unitK33(P.nu); k33Cache.set(P.nu, K33); }
  const k33 = smallMatvec(K33, 33, 33);
  // condensation: Rᵀ (24×9) and [R | KaaInv] (9×33)
  const RT = new Float64Array(24 * 9);
  for (let k = 0; k < 9; k++) for (let j = 0; j < 24; j++) RT[j * 9 + k] = P.R[k * 24 + j];
  const condS = smallMatvec(RT, 24, 9);
  const condR = smallMatvec(P.R, 9, 24);
  const condK = smallMatvec(P.KaaInv, 9, 9);

  // scratch of this thread
  const ue = new Float64Array(24), al = new Float64Array(9), fe = new Float64Array(24), ra = new Float64Array(9);
  const ve = new Float64Array(24), we = new Float64Array(9);
  const x33 = new Float64Array(33), y33 = new Float64Array(33);
  const gpS = new Float64Array(48), gpP = new Float64Array(8);
  const Pg = new Float64Array(9), dH = new Float64Array(9);
  const t9 = new Float64Array(9), t9b = new Float64Array(9);
  // Gauss point state: H (9, row-major ∂u_i/∂X_J), S (6), unit flow direction n (6), θ, θ̄, peeq
  const W = new Float64Array(26);

  const gatherElement = (e: number, x: Float64Array, xa: Float64Array, outU: Float64Array, outA: Float64Array) => {
    const o8 = e * 8;
    for (let a = 0; a < 8; a++) {
      const n3 = en[o8 + a] * 3;
      outU[a * 3] = x[n3]; outU[a * 3 + 1] = x[n3 + 1]; outU[a * 3 + 2] = x[n3 + 2];
    }
    for (let k = 0; k < 9; k++) outA[k] = xa[e * 9 + k];
  };
  const scatterNodes = (e: number, f: Float64Array, y: Float64Array) => {
    const o8 = e * 8;
    for (let a = 0; a < 8; a++) {
      const n3 = en[o8 + a] * 3;
      y[n3] += f[a * 3]; y[n3 + 1] += f[a * 3 + 1]; y[n3 + 2] += f[a * 3 + 2];
    }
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
  /** add c·P·∇N (P row-major 3×3) to the element forces */
  const scatterGp = (g: number, c: number, P9: Float64Array, f: Float64Array, r: Float64Array) => {
    const gr = g * 24;
    const P00 = P9[0], P01 = P9[1], P02 = P9[2], P10 = P9[3], P11 = P9[4], P12 = P9[5], P20 = P9[6], P21 = P9[7], P22 = P9[8];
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

  /** a new plastic slot for element e (atomic: several threads may allocate); data of a slot ≥ capacity is not written */
  const alloc = (e: number): number => {
    const s = Atomics.add(A.slotCtl, 0, 1);
    A.slotOf[e] = s;
    return s;
  };

  /**
   * Stress at a Gauss point from W[0..8] = H: S into W[9..14], plastic flow direction / tangent factors into
   * W[15..22] (θ̄ = 0 when elastic), new peeq into W[23]; writes the trial plastic state of the element's slot and
   * allocates a slot for a newly yielding element. Returns the slot.
   */
  const material = (e: number, g: number, mi: number, slot: number): number => {
    const epC = A.epC, epT = A.epT, cap = A.slotCtl[1];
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
    const co = slot >= 0 && slot < cap ? slot * EP_SLOT + g * 7 : -1;
    if (co >= 0) {
      e0 -= epC[co]; e1 -= epC[co + 1]; e2 -= epC[co + 2]; e3 -= epC[co + 3]; e4 -= epC[co + 4]; e5 -= epC[co + 5];
      pe = epC[co + 6];
    }
    const G = mG[mi], G2 = 2 * G, G3 = 3 * G;
    const tr = e0 + e1 + e2, m = tr / 3;
    let p = mK[mi] * tr;
    let s0 = G2 * (e0 - m), s1 = G2 * (e1 - m), s2 = G2 * (e2 - m), s3_ = G2 * e3, s4 = G2 * e4, s5 = G2 * e5;
    W[21] = 1; W[22] = 0; W[23] = pe;
    if (plastic) {
      const ss = s0 * s0 + s1 * s1 + s2 * s2 + 2 * (s3_ * s3_ + s4 * s4 + s5 * s5);
      const q = Math.sqrt(1.5 * ss);
      const epsU = mEU[mi], Hh = mH[mi], rr = mR ? mR[mi] : 1;
      const syAt = (x: number) => (x < epsU ? mY[mi] + Hh * x : mU[mi]);
      const sy0 = syAt(pe);
      // plastic strain increment (tensor components), deviator scale, new peeq
      let d0 = 0, d1 = 0, d2 = 0, d3 = 0, d4 = 0, d5 = 0, sc = 1, peN = pe, plast = false;
      if (rr === 1) {
        // J2 (von Mises), radial return: q − 3G Δp = σy(pe + Δp)
        if (q - sy0 > 1e-9 * sy0) {
          let dp: number, Hc: number;
          if (pe < epsU) {
            Hc = Hh; dp = (q - sy0) / (G3 + Hh);
            // across the kink at epsU: continue on the flat part
            if (pe + dp > epsU) { dp = (q - mU[mi]) / G3; Hc = 0; }
          } else { Hc = 0; dp = (q - sy0) / G3; }
          if (pe + dp >= epsU) Hc = 0;
          if (dp > 0) {
            plast = true;
            const nrm = 1 / Math.sqrt(ss);
            W[15] = s0 * nrm; W[16] = s1 * nrm; W[17] = s2 * nrm; W[18] = s3_ * nrm; W[19] = s4 * nrm; W[20] = s5 * nrm;
            sc = 1 - (G3 * dp) / q;
            W[21] = sc;
            W[22] = 1 / (1 + Hc / G3) - (1 - sc);
            const k = (1.5 * dp) / q;
            d0 = k * s0; d1 = k * s1; d2 = k * s2; d3 = k * s3_; d4 = k * s4; d5 = k * s5;
            peN = pe + dp;
          }
        }
      } else {
        // pressure-dependent yield (Raghava paraboloid, r = σc/σt; review: plastics are stronger in compression)
        //   F = q² + 3 (r − 1) σy p − r σy² = 0,  associated flow  Δεp = Δλ (3 s + (r − 1) σy I)
        // (plastic Poisson ratio (2 − r)/(1 + r), 0.30 for r = 1.3; Raghava et al. 1973), peeq work-conjugate:
        //   σy Δpe = σ:Δεp, which in uniaxial tension is the axial plastic strain. The return is closed in s and p:
        //   s = s_tr / D, D = 1 + 6GΔλ,  p = p_tr − 3K (r − 1) σy Δλ; consistent tangent symmetric (Simo–Hughes).
        const rm = rr - 1, Kb = mK[mi], q2 = q * q;
        const Fy = (sy: number, pp: number, qq2: number) => qq2 + 3 * rm * sy * pp - rr * sy * sy;
        if (Fy(sy0, p, q2) > 1e-9 * sy0 * sy0) {
          plast = true;
          let sy = sy0, dl = 0, D = 1;
          for (let outer = 0; outer < 30; outer++) {
            // Δλ at fixed σy: g(Δλ) = q²/D² + 3 (r − 1) σy (p − 3K (r − 1) σy Δλ) − r σy², convex and decreasing
            const a = 3 * rm * sy, b = 3 * Kb * rm * sy;
            dl = 0;
            for (let it = 0; it < 40; it++) {
              D = 1 + 6 * G * dl;
              const gq = q2 / (D * D) + a * (p - b * dl) - rr * sy * sy;
              const dg = (-12 * G * q2) / (D * D * D) - a * b;
              const step = -gq / dg;
              dl = Math.max(0, dl + step);
              if (Math.abs(step) <= 1e-13 * (1 + dl) || Math.abs(gq) <= 1e-12 * sy * sy) break;
            }
            D = 1 + 6 * G * dl;
            const qn = q / D, pn = p - 3 * Kb * rm * sy * dl;
            const dpe = (dl * (2 * qn * qn + 3 * rm * sy * pn)) / sy;
            const target = syAt(pe + dpe);
            if (Math.abs(target - sy) <= 1e-10 * sy) break;
            // relaxed fixed point, exact for r = 1 on a linear piece
            const Hl = pe + dpe < epsU ? Hh : 0;
            sy += (target - sy) / (1 + Hl / G3);
          }
          D = 1 + 6 * G * dl;
          const qn = q / D, pn = p - 3 * Kb * rm * sy * dl;
          const w = 2 * qn * qn + 3 * rm * sy * pn;
          const dpe = (dl * w) / sy;
          peN = pe + dpe;
          sc = 1 / D;
          const v = rm * sy;
          d0 = dl * (3 * s0 * sc + v); d1 = dl * (3 * s1 * sc + v); d2 = dl * (3 * s2 * sc + v);
          d3 = dl * 3 * s3_ * sc; d4 = dl * 3 * s4 * sc; d5 = dl * 3 * s5 * sc;
          p = pn;
          // tangent 2G̃ P_dev + K I⊗I − c m⊗m, G̃ = G/D, m = Ĉ:n/|Ĉ:n|, c = |Ĉ:n|² / (n:Ĉ:n + K_h)
          const Gt = G / D, cs = 6 * Gt * sc, cv = 3 * Kb * v;
          const v0 = cs * s0 + cv, v1 = cs * s1 + cv, v2 = cs * s2 + cv, v3 = cs * s3_, v4 = cs * s4, v5 = cs * s5;
          const vv = v0 * v0 + v1 * v1 + v2 * v2 + 2 * (v3 * v3 + v4 * v4 + v5 * v5);
          const nCn = 12 * Gt * qn * qn + 9 * Kb * v * v;
          // hardening: K0 = −∂F/∂σy · H · w/σy, with the factor that makes the tangent exact for r = 1
          const Hl = peN < epsU ? Hh : 0;
          const K0 = (2 * rr * sy - 3 * rm * pn) * Hl * (w / sy);
          const den1 = 3 * G * Gt + Hl * (Gt - G);
          const c = (vv * den1) / Math.max(1e-30 * vv, nCn * den1 + K0 * 3 * G * Gt);
          const nrm = vv > 0 ? 1 / Math.sqrt(vv) : 0;
          W[15] = v0 * nrm; W[16] = v1 * nrm; W[17] = v2 * nrm; W[18] = v3 * nrm; W[19] = v4 * nrm; W[20] = v5 * nrm;
          W[21] = sc;
          W[22] = c / G2 || 1e-300;
        }
      }
      if (plast) {
        W[23] = peN;
        if (slot < 0) {
          slot = alloc(e);
          // the earlier Gauss points of the element were elastic: plain tangent there
          if (slot < cap) for (let gg = 0; gg < g; gg++) { A.cPl[slot * CACHE_PL + gg * 8 + 6] = 1; A.cPl[slot * CACHE_PL + gg * 8 + 7] = 0; }
        }
      }
      if (slot >= 0 && slot < cap) {
        const to = slot * EP_SLOT + g * 7;
        epT[to] = epC[to] + d0; epT[to + 1] = epC[to + 1] + d1; epT[to + 2] = epC[to + 2] + d2;
        epT[to + 3] = epC[to + 3] + d3; epT[to + 4] = epC[to + 4] + d4; epT[to + 5] = epC[to + 5] + d5;
        epT[to + 6] = peN;
        const cp = A.cPl, o = slot * CACHE_PL + g * 8;
        if (plast) for (let r = 0; r < 6; r++) cp[o + r] = W[15 + r];
        cp[o + 6] = W[21]; cp[o + 7] = W[22];
      }
      if (plast) { s0 *= sc; s1 *= sc; s2 *= sc; s3_ *= sc; s4 *= sc; s5 *= sc; }
    }
    W[9] = s0 + p; W[10] = s1 + p; W[11] = s2 + p; W[12] = s3_; W[13] = s4; W[14] = s5;
    return slot;
  };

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

  /** internal forces of (u, α) into fu (no springs) and fa; fills the Gauss point cache; `out`: nodal averaging */
  function evaluate(a: number, b: number, out: boolean): void {
    const { u, alpha, fu, fa, cHS, accS, accP, accW, elGeom, nodeMat } = A;
    for (let e = a; e < b; e++) {
      gatherElement(e, u, alpha, ue, al);
      const mi = elMat ? elMat[e] : 0;
      const c = (elFill[e] * h * h) / 8;
      let slot = A.slotOf[e];
      fe.fill(0); ra.fill(0);
      let pl = 0;
      for (let g = 0; g < 8; g++) {
        gradAt(g, ue, al, W, 0);
        slot = material(e, g, mi, slot);
        if (W[22] !== 0) pl = 1;
        if (cHS) {
          const o = e * CACHE_HS + g * 15;
          for (let r = 0; r < 15; r++) cHS[o + r] = W[r];
        }
        firstPK();
        scatterGp(g, c, Pg, fe, ra);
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
      A.elPlastic[e] = pl;
      for (let k = 0; k < 9; k++) fa[e * 9 + k] = ra[k];
      scatterNodes(e, fe, fu);
      if (!out) continue;
      const o8 = e * 8;
      for (let k = 0; k < 8; k++) {
        const n = en[o8 + k];
        if (nodeMat && elMat && elMat[e] !== nodeMat[n]) continue;
        const w = elGeom[e];
        accW[n] += w;
        for (let g = 0; g < 8; g++) {
          const x = w * EX[k * 8 + g];
          for (let r = 0; r < 6; r++) accS[n * 6 + r] += x * gpS[g * 6 + r];
          accP[n * 6] += x * gpP[g];
        }
      }
    }
  }

  /** tangent product at the state of the last evaluate (from the cache), element part, into yu and ya */
  function tangent(a: number, b: number): void {
    const { v, w, yu, ya, cHS, cPl, elPlastic, slotOf } = A;
    for (let e = a; e < b; e++) {
      gatherElement(e, v, w, ve, we);
      const mi = elMat ? elMat[e] : 0;
      if (!geometric && !elPlastic[e]) {
        // elastic small strain: the linear element matrix
        const k = elFill[e] * mE[mi] * h;
        x33.set(ve); x33.set(we, 24);
        k33(x33, y33);
        for (let i = 0; i < 24; i++) fe[i] = k * y33[i];
        for (let i = 0; i < 9; i++) ya[e * 9 + i] = k * y33[24 + i];
        scatterNodes(e, fe, yu);
        continue;
      }
      const G2 = 2 * mG[mi], Kb = mK[mi];
      const c = (elFill[e] * h * h) / 8;
      const pOff = elPlastic[e] ? slotOf[e] * CACHE_PL : -1;
      fe.fill(0); ra.fill(0);
      for (let g = 0; g < 8; g++) {
        gradAt(g, ve, we, dH, 0);
        // δE = sym(Fᵀ δH)
        let d0 = dH[0], d1 = dH[4], d2 = dH[8];
        let d3 = 0.5 * (dH[1] + dH[3]), d4 = 0.5 * (dH[5] + dH[7]), d5 = 0.5 * (dH[6] + dH[2]);
        let H00 = 0, H01 = 0, H02 = 0, H10 = 0, H11 = 0, H12 = 0, H20 = 0, H21 = 0, H22 = 0;
        if (cHS) {
          const o = e * CACHE_HS + g * 15;
          H00 = cHS[o]; H01 = cHS[o + 1]; H02 = cHS[o + 2]; H10 = cHS[o + 3]; H11 = cHS[o + 4]; H12 = cHS[o + 5];
          H20 = cHS[o + 6]; H21 = cHS[o + 7]; H22 = cHS[o + 8];
          // (Hᵀ δH)_IJ = H_kI δH_kJ
          d0 += H00 * dH[0] + H10 * dH[3] + H20 * dH[6];
          d1 += H01 * dH[1] + H11 * dH[4] + H21 * dH[7];
          d2 += H02 * dH[2] + H12 * dH[5] + H22 * dH[8];
          d3 += 0.5 * (H00 * dH[1] + H10 * dH[4] + H20 * dH[7] + H01 * dH[0] + H11 * dH[3] + H21 * dH[6]);
          d4 += 0.5 * (H01 * dH[2] + H11 * dH[5] + H21 * dH[8] + H02 * dH[1] + H12 * dH[4] + H22 * dH[7]);
          d5 += 0.5 * (H02 * dH[0] + H12 * dH[3] + H22 * dH[6] + H00 * dH[2] + H10 * dH[5] + H20 * dH[8]);
        }
        // δS = K tr I + 2Gθ dev − 2G θ̄ (n:δE) n
        let th = 1, tb = 0, po = 0;
        if (pOff >= 0) { po = pOff + g * 8; th = cPl[po + 6]; tb = cPl[po + 7]; }
        const tr = d0 + d1 + d2, m = tr / 3;
        const kp = Kb * tr, g2t = G2 * th;
        let S0 = kp + g2t * (d0 - m), S1 = kp + g2t * (d1 - m), S2 = kp + g2t * (d2 - m), S3 = g2t * d3, S4 = g2t * d4, S5 = g2t * d5;
        if (tb !== 0) {
          const n0 = cPl[po], n1 = cPl[po + 1], n2 = cPl[po + 2], n3 = cPl[po + 3], n4 = cPl[po + 4], n5 = cPl[po + 5];
          const nd = G2 * tb * (n0 * d0 + n1 * d1 + n2 * d2 + 2 * (n3 * d3 + n4 * d4 + n5 * d5));
          S0 -= nd * n0; S1 -= nd * n1; S2 -= nd * n2; S3 -= nd * n3; S4 -= nd * n4; S5 -= nd * n5;
        }
        // δP = δH S + F δS
        Pg[0] = S0; Pg[1] = S3; Pg[2] = S5; Pg[3] = S3; Pg[4] = S1; Pg[5] = S4; Pg[6] = S5; Pg[7] = S4; Pg[8] = S2;
        if (cHS) {
          const o = e * CACHE_HS + g * 15 + 9;
          const T00 = cHS[o], T11 = cHS[o + 1], T22 = cHS[o + 2], T01 = cHS[o + 3], T12 = cHS[o + 4], T20 = cHS[o + 5];
          let x = dH[0], y = dH[1], z = dH[2];
          Pg[0] += H00 * S0 + H01 * S3 + H02 * S5 + x * T00 + y * T01 + z * T20;
          Pg[1] += H00 * S3 + H01 * S1 + H02 * S4 + x * T01 + y * T11 + z * T12;
          Pg[2] += H00 * S5 + H01 * S4 + H02 * S2 + x * T20 + y * T12 + z * T22;
          x = dH[3]; y = dH[4]; z = dH[5];
          Pg[3] += H10 * S0 + H11 * S3 + H12 * S5 + x * T00 + y * T01 + z * T20;
          Pg[4] += H10 * S3 + H11 * S1 + H12 * S4 + x * T01 + y * T11 + z * T12;
          Pg[5] += H10 * S5 + H11 * S4 + H12 * S2 + x * T20 + y * T12 + z * T22;
          x = dH[6]; y = dH[7]; z = dH[8];
          Pg[6] += H20 * S0 + H21 * S3 + H22 * S5 + x * T00 + y * T01 + z * T20;
          Pg[7] += H20 * S3 + H21 * S1 + H22 * S4 + x * T01 + y * T11 + z * T12;
          Pg[8] += H20 * S5 + H21 * S4 + H22 * S2 + x * T20 + y * T12 + z * T22;
        }
        scatterGp(g, c, Pg, fe, ra);
      }
      for (let k = 0; k < 9; k++) ya[e * 9 + k] = ra[k];
      scatterNodes(e, fe, yu);
    }
  }

  /** preconditioner, first half: tU += Rᵀ rA_e (the condensed right-hand side) */
  function condScatter(a: number, b: number): void {
    const { rA, tU } = A;
    for (let e = a; e < b; e++) {
      for (let k = 0; k < 9; k++) t9[k] = rA[e * 9 + k];
      condS(t9, ve);
      scatterNodes(e, ve, tU);
    }
  }
  /** preconditioner, second half: zA_e = R zu_e + KaaInv rA_e / k_e */
  function condGather(a: number, b: number): void {
    const { zu, rA, zA } = A;
    for (let e = a; e < b; e++) {
      const mi = elMat ? elMat[e] : 0;
      const kInv = 1 / (elFill[e] * mE[mi] * h);
      gatherElement(e, zu, rA, ve, we);
      condR(ve, t9);
      condK(we, t9b);
      for (let k = 0; k < 9; k++) zA[e * 9 + k] = t9[k] + kInv * t9b[k];
    }
  }

  return {
    run(op, a, b) {
      if (op === OP_EVAL) evaluate(a, b, false);
      else if (op === OP_EVAL_OUT) evaluate(a, b, true);
      else if (op === OP_TANGENT) tangent(a, b);
      else if (op === OP_COND_SCATTER) condScatter(a, b);
      else if (op === OP_COND_GATHER) condGather(a, b);
    },
  };
}

/** Q[ij][a*8+b] = Σ_g ⅛ ∂_i N_a ∂_j N_b at the Gauss points of the unit cube (i, j = x, y, z). */
function gradientProducts(): Float64Array[] {
  const g = 1 / Math.sqrt(3);
  const Q = Array.from({ length: 9 }, () => new Float64Array(64));
  for (const [p0, q0, r0] of NODE_SIGNS) {
    const xi = p0 * g, eta = q0 * g, zeta = r0 * g;
    const G = NODE_SIGNS.map(([p, q, r]) => [
      (p * (1 + q * eta) * (1 + r * zeta)) / 4,
      ((1 + p * xi) * q * (1 + r * zeta)) / 4,
      ((1 + p * xi) * (1 + q * eta) * r) / 4,
    ]);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++)
        for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) Q[i * 3 + j][a * 8 + b] += (G[a][i] * G[b][j]) / 8;
  }
  return Q;
}

/** y += −K_σ x per element (no Dirichlet masking) for one thread of the buckling analysis. */
export function bkContext(A: BKArrays): LoopContext {
  const Q = gradientProducts();
  // Q_ij + Q_ji for the symmetric shear terms
  const Qs = [Q[0], Q[4], Q[8], Q[1].map((v, k) => v + Q[3][k]), Q[5].map((v, k) => v + Q[7][k]), Q[2].map((v, k) => v + Q[6][k])];
  const M = new Float64Array(64);
  const xe = new Float64Array(24);
  return {
    run(_op, a, b) {
      const { en, sw, x, y } = A;
      for (let e = a; e < b; e++) {
        const o = e * 6;
        const s0 = sw[o], s1 = sw[o + 1], s2 = sw[o + 2], s3 = sw[o + 3], s4 = sw[o + 4], s5 = sw[o + 5];
        if (s0 === 0 && s1 === 0 && s2 === 0 && s3 === 0 && s4 === 0 && s5 === 0) continue;
        const q0 = Qs[0], q1 = Qs[1], q2 = Qs[2], q3 = Qs[3], q4 = Qs[4], q5 = Qs[5];
        for (let k = 0; k < 64; k++) M[k] = s0 * q0[k] + s1 * q1[k] + s2 * q2[k] + s3 * q3[k] + s4 * q4[k] + s5 * q5[k];
        for (let c = 0; c < 8; c++) {
          const n3 = en[e * 8 + c] * 3;
          xe[c * 3] = x[n3]; xe[c * 3 + 1] = x[n3 + 1]; xe[c * 3 + 2] = x[n3 + 2];
        }
        for (let c = 0; c < 8; c++) {
          let y0 = 0, y1 = 0, y2 = 0;
          for (let d = 0; d < 8; d++) {
            const m = M[c * 8 + d];
            y0 += m * xe[d * 3]; y1 += m * xe[d * 3 + 1]; y2 += m * xe[d * 3 + 2];
          }
          const n3 = en[e * 8 + c] * 3;
          y[n3] += y0; y[n3 + 1] += y1; y[n3 + 2] += y2;
        }
      }
    },
  };
}
