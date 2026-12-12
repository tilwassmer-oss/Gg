/**
 * Stress constraint of generative design mode B ("as light as possible"): failure index per design voxel, its
 * p-norm over all design voxels of all load cases and the adjoint sensitivity. Formulas and sources:
 * docs/generative-design.md.
 *
 * - Stress at the element centre, relaxed (qp approach, Bruggi 2008): σ_e = ρ̄_e^q · E_e/h · S_c u_e, q = 0.5.
 *   S_c is the centre stress matrix of the hex8 element (h = 1, E = 1).
 * - Failure index with the pressure-dependent criterion of the analysis (Raghava, Caddell & Yeh 1973):
 *   g_e = σ_eq(σ_e) / σ_allow, σ_eq = ((r − 1) I1 + √((r − 1)² I1² + 4 r σ_vM²)) / (2 r); von Mises for r = 1.
 *   σ_eq is homogeneous of degree 1, so g_e = ρ̄_e^q · σ_eq(s_e) / σ_allow with s_e = E_e/h · S_c u_e.
 * - Aggregation: PN = (Σ_k Σ_e g_ek^P)^(1/P), P = 8.
 * - Sensitivity: dPN/dρ̄_e = Σ_k [ a_ek q ρ̄_e^(q−1) σ_eq(s_ek)/σ_allow − λ_ekᵀ (∂K_e/∂ρ̄_e) u_ek ],
 *   a_ek = (g_ek / PN)^(P−1), with one adjoint solve K λ_k = ∂PN/∂u_k per load case (same multigrid PCG).
 */
import { solvePCG, type Level } from '../fem';
import { vonMises6 } from '../tensor';

export interface StressSpec {
  /** centre stress matrix 6×24 (h = 1, E = 1), rows [xx, yy, zz, xy, yz, zx] */
  S: Float64Array;
  /** Young's modulus of the main material (MPa) and voxel edge (mm) */
  E: number;
  h: number;
  /** per element: E relative to `E` (several materials) */
  elE?: Float64Array;
  /** allowable stress σ_allow (MPa) */
  allow: number;
  /** compressive / tensile strength ratio r of the criterion (1 = von Mises) */
  ratio: number;
  /** relaxation exponent q (default 0.5) and p-norm exponent P (default 8) */
  q?: number;
  P?: number;
}

/** Raghava equivalent stress of a tensor and its gradient ∂σ_eq/∂σ (6 components, engineering shear order). */
export function raghava(s: ArrayLike<number>, r: number, grad?: Float64Array): number {
  const a = r - 1;
  const sx = s[0], sy = s[1], sz = s[2], xy = s[3], yz = s[4], zx = s[5];
  const vm2 = 0.5 * ((sx - sy) ** 2 + (sy - sz) ** 2 + (sz - sx) ** 2) + 3 * (xy * xy + yz * yz + zx * zx);
  const i1 = sx + sy + sz;
  const R = Math.sqrt(a * a * i1 * i1 + 4 * r * vm2);
  const eq = (a * i1 + R) / (2 * r);
  if (grad) {
    if (R < 1e-300) { grad.fill(0); return 0; }
    // ∂vm²/∂σ and ∂I1/∂σ
    const k = 1 / (2 * r), c1 = a + (a * a * i1) / R, c2 = (2 * r) / R;
    grad[0] = k * (c1 + c2 * (2 * sx - sy - sz));
    grad[1] = k * (c1 + c2 * (2 * sy - sz - sx));
    grad[2] = k * (c1 + c2 * (2 * sz - sx - sy));
    grad[3] = k * c2 * 6 * xy;
    grad[4] = k * c2 * 6 * yz;
    grad[5] = k * c2 * 6 * zx;
  }
  return eq;
}

/** equivalent stresses at the element centres of a displacement field (full material, no relaxation) */
export function centreStress(L: Level, u: Float64Array, spec: StressSpec, out = new Float64Array(L.nEl)): Float64Array {
  const ue = new Float64Array(24), s = new Float64Array(6), S = spec.S, en = L.elNodes;
  const f0 = spec.E / spec.h;
  for (let e = 0; e < L.nEl; e++) {
    gather(en, e, u, ue);
    const f = f0 * (spec.elE ? spec.elE[e] : 1);
    for (let i = 0; i < 6; i++) { let v = 0; const o = i * 24; for (let j = 0; j < 24; j++) v += S[o + j] * ue[j]; s[i] = f * v; }
    out[e] = spec.ratio === 1 ? vonMises6(s) : raghava(s, spec.ratio);
  }
  return out;
}

function gather(en: Int32Array, e: number, u: Float64Array, ue: Float64Array) {
  for (let a = 0; a < 8; a++) {
    const n3 = en[e * 8 + a] * 3;
    ue[a * 3] = u[n3]; ue[a * 3 + 1] = u[n3 + 1]; ue[a * 3 + 2] = u[n3 + 2];
  }
}

/**
 * p-norm of the failure index over `set` (element ids) for the displacements `us` of the design ρ̄ and its
 * derivative with respect to ρ̄. The element weights of the hierarchy must belong to ρ̄ (set by `compliances`);
 * `lams` holds the adjoint solutions (warm start, updated). `base`: element weights of the full part.
 */
export function stressPNorm(
  levels: Level[], us: Float64Array[], rho: Float64Array, set: Int32Array, spec: StressSpec,
  base: Float64Array, penal: number, eMin: number, lams: (Float64Array | undefined)[], tol: number,
): { pn: number; maxG: number; dpn: Float64Array; cgIt: number } {
  const L0 = levels[0], n = L0.nEl, en = L0.elNodes;
  const q = spec.q ?? 0.5, P = spec.P ?? 8, r = spec.ratio, allow = spec.allow, S = spec.S;
  const f0 = spec.E / spec.h;
  const nc = us.length, m = set.length;
  // pass 1: centre stresses s_e (full material), σ_eq and g for every case
  const eq = new Float64Array(nc * m), grads = new Float64Array(nc * m * 6);
  const ue = new Float64Array(24), s = new Float64Array(6), gr = new Float64Array(6);
  let maxG = 0;
  for (let k = 0; k < nc; k++) {
    for (let j = 0; j < m; j++) {
      const e = set[j];
      gather(en, e, us[k], ue);
      const f = f0 * (spec.elE ? spec.elE[e] : 1);
      for (let i = 0; i < 6; i++) { let v = 0; const o = i * 24; for (let c = 0; c < 24; c++) v += S[o + c] * ue[c]; s[i] = f * v; }
      const v = raghava(s, r, gr);
      eq[k * m + j] = v;
      grads.set(gr, (k * m + j) * 6);
      const g = Math.max(rho[e], 0) ** q * v / allow;
      if (g > maxG) maxG = g;
    }
  }
  // p-norm, scaled by the largest value against overflow: PN = maxG · (Σ (g/maxG)^P)^(1/P)
  let sum = 0;
  const gOf = (k: number, j: number) => Math.max(rho[set[j]], 0) ** q * eq[k * m + j] / allow;
  if (maxG > 0) for (let k = 0; k < nc; k++) for (let j = 0; j < m; j++) sum += (gOf(k, j) / maxG) ** P;
  const pn = maxG > 0 ? maxG * sum ** (1 / P) : 0;
  const dpn = new Float64Array(n);
  let cgIt = 0;
  if (!(pn > 0)) return { pn, maxG, dpn, cgIt };
  const K1 = L0.K1, scale = L0.scale;
  const rhs = new Float64Array(L0.nNodes * 3), vec = new Float64Array(24), le = new Float64Array(24);
  for (let k = 0; k < nc; k++) {
    rhs.fill(0);
    for (let j = 0; j < m; j++) {
      const e = set[j], re = Math.max(rho[e], 1e-12);
      const g = gOf(k, j);
      if (g <= 0) continue;
      const ak = (g / pn) ** (P - 1);
      // explicit part (relaxation factor)
      dpn[e] += ak * q * re ** (q - 1) * eq[k * m + j] / allow;
      // ∂PN/∂u_e = a · ρ̄^q / σ_allow · f · S_cᵀ ∂σ_eq/∂σ
      const c = ak * re ** q / allow * f0 * (spec.elE ? spec.elE[e] : 1);
      const go = (k * m + j) * 6;
      vec.fill(0);
      for (let i = 0; i < 6; i++) {
        const w = c * grads[go + i];
        if (w === 0) continue;
        const o = i * 24;
        for (let cc = 0; cc < 24; cc++) vec[cc] += w * S[o + cc];
      }
      for (let a = 0; a < 8; a++) {
        const n3 = en[e * 8 + a] * 3;
        rhs[n3] += vec[a * 3]; rhs[n3 + 1] += vec[a * 3 + 1]; rhs[n3 + 2] += vec[a * 3 + 2];
      }
    }
    for (let i = 0; i < rhs.length; i++) if (L0.fixed[i]) rhs[i] = 0;
    const sol = solvePCG(levels, rhs, { tol, x0: lams[k] });
    lams[k] = sol.u;
    cgIt += sol.iterations;
    // implicit part: − λ_eᵀ ∂K_e/∂ρ̄_e u_e
    const lam = sol.u, u = us[k];
    for (let e = 0; e < n; e++) {
      gather(en, e, lam, le);
      gather(en, e, u, ue);
      let t = 0;
      for (let i = 0; i < 24; i++) {
        if (le[i] === 0) continue;
        let v = 0;
        const o = i * 24;
        for (let j = 0; j < 24; j++) v += K1[o + j] * ue[j];
        t += le[i] * v;
      }
      if (t !== 0) dpn[e] -= penal * Math.max(rho[e], 0) ** (penal - 1) * (1 - eMin) * base[e] * scale * t;
    }
  }
  return { pn, maxG, dpn, cgIt };
}
