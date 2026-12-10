/**
 * Linear buckling (eigenvalue) analysis: the smallest load factor λ_cr at which (K + λ K_σ) φ = 0 has a non-trivial
 * solution, K_σ = geometric (initial-stress) stiffness of the linear stress state of one load case.
 *
 * Solved as the largest eigenvalue μ = 1/λ of −K_σ φ = μ K φ with LOBPCG (Knyazev 2001, one vector, K-orthonormal
 * basis), preconditioned with one multigrid V-cycle ≈ K⁻¹. No inner solves, only three extra vectors per step.
 * μ ≤ 0: the load stabilises the part (tension), there is no buckling load.
 *
 * K_σ per element: h·w_e Σ_g ⅛ ∇N_aᵀ σ_e ∇N_b (all three displacement components), σ_e = element-centre stress of
 * the case at λ = 1, w_e = fill weight, ∇N for the unit cube at the 2×2×2 Gauss points.
 */
import { matvec, vcyclePreconditioner, type Level } from './fem';
import { NODE_SIGNS, type Hex8 } from './hex8';

export interface BucklingInput {
  levels: Level[];
  hex: Hex8;
  /** modulus of the main material; per element relative modulus (multi-material) or null */
  E: number;
  elE: Float64Array | null;
  /** fill weight per element (volume share) */
  elGeom: Float64Array;
  /** displacement of the load case at λ = 1 */
  u: Float64Array;
  tol?: number;
  maxIter?: number;
}

export interface BucklingResult {
  /** critical load factor, Infinity if the case does not compress the part enough to buckle */
  factor: number;
  /** buckling mode, normalised to max |φ| = 1 */
  mode: Float64Array | null;
  iterations: number;
  converged: boolean;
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

export function runBuckling(inp: BucklingInput): BucklingResult {
  const L = inp.levels[0];
  const { nEl, elNodes, h } = L;
  const nDof = L.nNodes * 3;
  const fixed = L.fixed;
  // element-centre stresses of the case (xx, yy, zz, xy, yz, zx)
  const sig = new Float64Array(nEl * 6);
  const ue = new Float64Array(24);
  const Sc = inp.hex.Scenter;
  for (let e = 0; e < nEl; e++) {
    for (let a = 0; a < 8; a++) {
      const n3 = elNodes[e * 8 + a] * 3;
      ue[a * 3] = inp.u[n3]; ue[a * 3 + 1] = inp.u[n3 + 1]; ue[a * 3 + 2] = inp.u[n3 + 2];
    }
    const f = (inp.E * (inp.elE ? inp.elE[e] : 1)) / h;
    for (let r = 0; r < 6; r++) {
      let v = 0;
      for (let c = 0; c < 24; c++) v += Sc[r * 24 + c] * ue[c];
      sig[e * 6 + r] = f * v;
    }
  }
  const Q = gradientProducts();
  // Q_ij + Q_ji for the symmetric shear terms
  const Qs = [Q[0], Q[4], Q[8], Q[1].map((v, k) => v + Q[3][k]), Q[5].map((v, k) => v + Q[7][k]), Q[2].map((v, k) => v + Q[6][k])];
  const M = new Float64Array(64);
  const xe = new Float64Array(24);
  /** y = −K_σ x */
  const negKs = (x: Float64Array, y: Float64Array) => {
    y.fill(0);
    for (let e = 0; e < nEl; e++) {
      const w = -h * inp.elGeom[e];
      if (w === 0) continue;
      const o = e * 6;
      M.fill(0);
      for (let c = 0; c < 6; c++) {
        const s = sig[o + c] * w;
        if (s === 0) continue;
        const q = Qs[c];
        for (let k = 0; k < 64; k++) M[k] += s * q[k];
      }
      for (let a = 0; a < 8; a++) {
        const n3 = elNodes[e * 8 + a] * 3;
        xe[a * 3] = x[n3]; xe[a * 3 + 1] = x[n3 + 1]; xe[a * 3 + 2] = x[n3 + 2];
      }
      for (let a = 0; a < 8; a++) {
        let y0 = 0, y1 = 0, y2 = 0;
        for (let b = 0; b < 8; b++) {
          const m = M[a * 8 + b];
          y0 += m * xe[b * 3]; y1 += m * xe[b * 3 + 1]; y2 += m * xe[b * 3 + 2];
        }
        const n3 = elNodes[e * 8 + a] * 3;
        y[n3] += y0; y[n3 + 1] += y1; y[n3 + 2] += y2;
      }
    }
    for (let i = 0; i < nDof; i++) if (fixed[i]) y[i] = 0;
  };
  const Kx = (x: Float64Array, y: Float64Array) => matvec(L, x, y);
  const vc = vcyclePreconditioner(inp.levels);
  const T = (r: Float64Array, z: Float64Array) => {
    vc(r, z);
    for (let i = 0; i < nDof; i++) if (fixed[i]) z[i] = 0;
  };
  const dot = (a: Float64Array, b: Float64Array) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  };

  // start vector: the K⁻¹-smoothed compressive part of K_σ applied to a smooth field (deterministic)
  const x = new Float64Array(nDof), Ax = new Float64Array(nDof), Bx = new Float64Array(nDof);
  const tmp = new Float64Array(nDof);
  for (let n = 0; n < L.nNodes; n++) {
    const gnode = L.nodeGrid[n];
    const gx = L.nx + 1, gy = L.ny + 1;
    const i = gnode % gx, j = Math.floor(gnode / gx) % gy, k = Math.floor(gnode / (gx * gy));
    for (let d = 0; d < 3; d++) tmp[n * 3 + d] = Math.sin(0.37 * i + 1.3 * d) + Math.cos(0.29 * j + 0.7 * d) + Math.sin(0.23 * k + 2.1 * d);
  }
  for (let i = 0; i < nDof; i++) if (fixed[i]) tmp[i] = 0;
  T(tmp, x);
  const normB = (v: Float64Array, Bv: Float64Array, Av: Float64Array) => {
    const s = Math.sqrt(Math.max(dot(v, Bv), 1e-300));
    for (let i = 0; i < nDof; i++) { v[i] /= s; Bv[i] /= s; Av[i] /= s; }
  };
  Kx(x, Bx); negKs(x, Ax); normB(x, Bx, Ax);
  let mu = dot(x, Ax);
  const r = new Float64Array(nDof), w = new Float64Array(nDof), Aw = new Float64Array(nDof), Bw = new Float64Array(nDof);
  const p = new Float64Array(nDof), Ap = new Float64Array(nDof), Bp = new Float64Array(nDof);
  let hasP = false;
  const tol = inp.tol ?? 1e-4;
  const maxIter = inp.maxIter ?? 300;
  let it = 0, converged = false;
  for (; it < maxIter; it++) {
    for (let i = 0; i < nDof; i++) r[i] = Ax[i] - mu * Bx[i];
    const rn = Math.sqrt(dot(r, r)), bn = Math.sqrt(dot(Bx, Bx));
    if (rn <= tol * Math.max(Math.abs(mu), 1e-30) * bn) { converged = true; break; }
    T(r, w);
    // B-orthogonalise w against x (and p) for a well-conditioned 3×3 problem
    Kx(w, Bw);
    let c = dot(w, Bx);
    for (let i = 0; i < nDof; i++) { w[i] -= c * x[i]; Bw[i] -= c * Bx[i]; }
    if (hasP) {
      c = dot(w, Bp);
      for (let i = 0; i < nDof; i++) { w[i] -= c * p[i]; Bw[i] -= c * Bp[i]; }
    }
    const wn = Math.sqrt(Math.max(dot(w, Bw), 0));
    if (!(wn > 1e-14)) { converged = true; break; }
    for (let i = 0; i < nDof; i++) { w[i] /= wn; Bw[i] /= wn; }
    negKs(w, Aw);
    // Rayleigh–Ritz on span{x, w, p} (B-orthonormal basis ⇒ standard symmetric eigenproblem)
    const basis = hasP ? 3 : 2;
    const V = [x, w, p], AV = [Ax, Aw, Ap];
    const G = new Float64Array(9);
    for (let a = 0; a < basis; a++) for (let b = a; b < basis; b++) G[a * 3 + b] = G[b * 3 + a] = dot(V[a], AV[b]);
    const cvec = largestEigvec(G, basis);
    mu = cvec.value;
    // p ← w c1 + p c2 (stays B-orthogonal to the new x up to round-off), x ← x c0 + p
    const [c0, c1, c2] = cvec.vec;
    for (let i = 0; i < nDof; i++) {
      const pi = c1 * w[i] + (hasP ? c2 * p[i] : 0);
      const api = c1 * Aw[i] + (hasP ? c2 * Ap[i] : 0);
      const bpi = c1 * Bw[i] + (hasP ? c2 * Bp[i] : 0);
      p[i] = pi; Ap[i] = api; Bp[i] = bpi;
      x[i] = c0 * x[i] + pi; Ax[i] = c0 * Ax[i] + api; Bx[i] = c0 * Bx[i] + bpi;
    }
    // re-normalise p (B-norm) and refresh x's products now and then against drift
    const pn = Math.sqrt(Math.max(dot(p, Bp), 0));
    hasP = pn > 1e-14;
    if (hasP) {
      // B-orthogonalise p against x, then normalise
      const cp = dot(p, Bx);
      for (let i = 0; i < nDof; i++) { p[i] -= cp * x[i]; Ap[i] -= cp * Ax[i]; Bp[i] -= cp * Bx[i]; }
      const pn2 = Math.sqrt(Math.max(dot(p, Bp), 0));
      hasP = pn2 > 1e-14;
      if (hasP) for (let i = 0; i < nDof; i++) { p[i] /= pn2; Ap[i] /= pn2; Bp[i] /= pn2; }
    }
    if (it % 20 === 19) { Kx(x, Bx); negKs(x, Ax); }
    normB(x, Bx, Ax);
    mu = dot(x, Ax);
  }
  if (!(mu > 0)) return { factor: Infinity, mode: null, iterations: it, converged };
  let mx = 0;
  for (let n = 0; n < L.nNodes; n++) mx = Math.max(mx, Math.hypot(x[n * 3], x[n * 3 + 1], x[n * 3 + 2]));
  const mode = new Float64Array(nDof);
  for (let i = 0; i < nDof; i++) mode[i] = x[i] / (mx || 1);
  return { factor: 1 / mu, mode, iterations: it, converged };
}

/** Largest eigenvalue and eigenvector of a symmetric n×n (n ≤ 3, stored 3×3) matrix, cyclic Jacobi. */
function largestEigvec(G: Float64Array, n: number): { value: number; vec: [number, number, number] } {
  const A = Float64Array.from(G);
  const V = new Float64Array(9);
  V[0] = V[4] = V[8] = 1;
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) off += A[a * 3 + b] ** 2;
    if (off < 1e-30) break;
    for (let a = 0; a < n; a++)
      for (let b = a + 1; b < n; b++) {
        const apq = A[a * 3 + b];
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (A[b * 3 + b] - A[a * 3 + a]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
        for (let k = 0; k < n; k++) {
          const akp = A[k * 3 + a], akq = A[k * 3 + b];
          A[k * 3 + a] = cs * akp - sn * akq;
          A[k * 3 + b] = sn * akp + cs * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = A[a * 3 + k], aqk = A[b * 3 + k];
          A[a * 3 + k] = cs * apk - sn * aqk;
          A[b * 3 + k] = sn * apk + cs * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = V[k * 3 + a], vkq = V[k * 3 + b];
          V[k * 3 + a] = cs * vkp - sn * vkq;
          V[k * 3 + b] = sn * vkp + cs * vkq;
        }
      }
  }
  let best = 0;
  for (let a = 1; a < n; a++) if (A[a * 3 + a] > A[best * 3 + best]) best = a;
  return { value: A[best * 3 + best], vec: [V[best], n > 1 ? V[3 + best] : 0, n > 2 ? V[6 + best] : 0] };
}
