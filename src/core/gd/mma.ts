/**
 * Method of Moving Asymptotes (Svanberg 1987, "The method of moving asymptotes – a new method for structural
 * optimization"; asymptote and move-limit rules and the artificial variables y as in Svanberg's mmasub 2007):
 *
 *   min f0(x) + a0·z + Σ (c_i y_i + ½ d_i y_i²)   s.t.  f_i(x) − a_i z − y_i ≤ 0,  xmin ≤ x ≤ xmax,  y, z ≥ 0
 *
 * Each iteration replaces f0, f_i by convex separable approximations p/(U − x) + q/(x − L) + r and solves that
 * subproblem through its dual: for given multipliers λ ≥ 0 the minimising x and y have closed forms, and the
 * concave dual function of the few multipliers (m = 1 … 3) is maximised by a projected Newton method.
 * With a_i = 0 (as used here) z drops out (z = 0).
 */

export interface MmaOptions {
  /** move limit as a share of xmax − xmin (default 0.2) */
  move?: number;
  /** first asymptote distance as a share of xmax − xmin (default 0.5) */
  asyInit?: number;
  asyInc?: number;
  asyDec?: number;
  /** penalty of infeasibility: c_i (default 1000) and d_i (default 1) */
  c?: number;
  d?: number;
}

export class MMA {
  private readonly low: Float64Array;
  private readonly upp: Float64Array;
  private readonly xold1: Float64Array;
  private readonly xold2: Float64Array;
  private iter = 0;
  /** move limit (may be changed between iterations, e.g. to shrink a trust region) */
  move: number;
  private readonly asyInit: number;
  private readonly asyInc: number;
  private readonly asyDec: number;
  private readonly c: number;
  private readonly d: number;

  constructor(readonly n: number, readonly m: number, opt: MmaOptions = {}) {
    this.low = new Float64Array(n);
    this.upp = new Float64Array(n);
    this.xold1 = new Float64Array(n);
    this.xold2 = new Float64Array(n);
    this.move = opt.move ?? 0.2;
    this.asyInit = opt.asyInit ?? 0.5;
    this.asyInc = opt.asyInc ?? 1.2;
    this.asyDec = opt.asyDec ?? 0.7;
    this.c = opt.c ?? 1000;
    this.d = opt.d ?? 1;
  }

  /** start the asymptotes afresh (after a change of the problem, e.g. a sharper projection) */
  resetAsymptotes(): void {
    this.iter = 0;
  }

  /**
   * One MMA step: x (in place) ← minimiser of the subproblem at x. f0/df0: objective and its gradient;
   * fval/dfdx: constraint values (≤ 0 is feasible) and gradients. Returns the largest change of a variable.
   */
  update(x: Float64Array, xmin: number, xmax: number, df0: Float64Array, fval: ArrayLike<number>, dfdx: Float64Array[]): number {
    const { n, m, low, upp, xold1, xold2 } = this;
    const span = xmax - xmin;
    this.iter++;
    // asymptotes
    if (this.iter <= 2) {
      for (let j = 0; j < n; j++) { low[j] = x[j] - this.asyInit * span; upp[j] = x[j] + this.asyInit * span; }
    } else {
      for (let j = 0; j < n; j++) {
        const zz = (x[j] - xold1[j]) * (xold1[j] - xold2[j]);
        const g = zz > 0 ? this.asyInc : zz < 0 ? this.asyDec : 1;
        let lo = x[j] - g * (xold1[j] - low[j]), up = x[j] + g * (upp[j] - xold1[j]);
        lo = Math.min(x[j] - 0.01 * span, Math.max(x[j] - 10 * span, lo));
        up = Math.max(x[j] + 0.01 * span, Math.min(x[j] + 10 * span, up));
        low[j] = lo; upp[j] = up;
      }
    }
    // bounds of the subproblem (move limit and distance to the asymptotes)
    const alpha = new Float64Array(n), beta = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      alpha[j] = Math.max(xmin, low[j] + 0.1 * (x[j] - low[j]), x[j] - this.move * span);
      beta[j] = Math.min(xmax, upp[j] - 0.1 * (upp[j] - x[j]), x[j] + this.move * span);
    }
    // convex approximations: p, q of the objective (row 0) and the constraints (rows 1..m)
    const raa0 = 1e-5;
    const P: Float64Array[] = [], Q: Float64Array[] = [];
    const r = new Float64Array(m);
    const approx = (g: Float64Array): [Float64Array, Float64Array, number] => {
      const p = new Float64Array(n), q = new Float64Array(n);
      let s = 0;
      for (let j = 0; j < n; j++) {
        const ux = upp[j] - x[j], xl = x[j] - low[j];
        const gp = Math.max(g[j], 0), gm = Math.max(-g[j], 0), reg = 0.001 * (gp + gm) + raa0 / span;
        p[j] = ux * ux * (gp + reg);
        q[j] = xl * xl * (gm + reg);
        s += p[j] / ux + q[j] / xl;
      }
      return [p, q, s];
    };
    const [p0, q0] = approx(df0);
    for (let i = 0; i < m; i++) {
      const [p, q, s] = approx(dfdx[i]);
      P.push(p); Q.push(q);
      r[i] = fval[i] - s;
    }
    const xNew = this.solveDual(p0, q0, P, Q, r, alpha, beta);
    xold2.set(xold1);
    xold1.set(x);
    let change = 0;
    for (let j = 0; j < n; j++) { change = Math.max(change, Math.abs(xNew[j] - x[j])); x[j] = xNew[j]; }
    return change;
  }

  /** maximise the dual function over λ ≥ 0 (projected Newton with backtracking); returns x(λ*) */
  private solveDual(p0: Float64Array, q0: Float64Array, P: Float64Array[], Q: Float64Array[], r: Float64Array,
    alpha: Float64Array, beta: Float64Array): Float64Array {
    const { n, m, low, upp, c, d } = this;
    const x = new Float64Array(n);
    const lam = new Float64Array(m);
    // x(λ) and the dual value, gradient and Hessian at λ
    const evalAt = (l: Float64Array, wantH: boolean) => {
      let W = 0;
      const g = new Float64Array(m), H = new Float64Array(m * m);
      for (let i = 0; i < m; i++) g[i] = r[i];
      for (let j = 0; j < n; j++) {
        let pj = p0[j], qj = q0[j];
        for (let i = 0; i < m; i++) { pj += l[i] * P[i][j]; qj += l[i] * Q[i][j]; }
        const sp = Math.sqrt(pj), sq = Math.sqrt(qj);
        let xj = (sp * low[j] + sq * upp[j]) / (sp + sq);
        const interior = xj > alpha[j] && xj < beta[j];
        if (xj < alpha[j]) xj = alpha[j];
        else if (xj > beta[j]) xj = beta[j];
        x[j] = xj;
        const ux = upp[j] - xj, xl = xj - low[j];
        W += pj / ux + qj / xl;
        for (let i = 0; i < m; i++) g[i] += P[i][j] / ux + Q[i][j] / xl;
        if (wantH && interior) {
          const psi2 = (2 * pj) / (ux * ux * ux) + (2 * qj) / (xl * xl * xl);
          for (let i = 0; i < m; i++) {
            const gi = P[i][j] / (ux * ux) - Q[i][j] / (xl * xl);
            for (let k = 0; k <= i; k++) {
              const gk = P[k][j] / (ux * ux) - Q[k][j] / (xl * xl);
              H[i * m + k] -= (gi * gk) / psi2;
            }
          }
        }
      }
      for (let i = 0; i < m; i++) {
        W += l[i] * r[i];
        const y = Math.max(0, (l[i] - c) / d);
        W += c * y + 0.5 * d * y * y - l[i] * y;
        g[i] -= y;
        if (wantH && l[i] > c) H[i * m + i] -= 1 / d;
        for (let k = 0; k < i; k++) H[k * m + i] = H[i * m + k];
      }
      return { W, g, H };
    };
    let cur = evalAt(lam, true);
    for (let it = 0; it < 200; it++) {
      // projected gradient: converged when no ascent direction is left
      let pg = 0;
      for (let i = 0; i < m; i++) pg = Math.max(pg, lam[i] > 0 ? Math.abs(cur.g[i]) : Math.max(0, cur.g[i]));
      if (pg < 1e-10 * (1 + Math.abs(cur.W))) break;
      // Newton direction on the free multipliers (−H positive definite), gradient step as fallback
      const free = [...Array(m).keys()].filter((i) => lam[i] > 0 || cur.g[i] > 0);
      const dir = new Float64Array(m);
      const k = free.length;
      const A = new Float64Array(k * k), b = new Float64Array(k);
      free.forEach((i, a) => { b[a] = cur.g[i]; free.forEach((j, bb) => { A[a * k + bb] = -cur.H[i * m + j]; }); A[a * k + a] += 1e-12 * (1 + Math.abs(A[a * k + a])); });
      const sol = solveSmall(A, b, k);
      if (sol && free.every((_, a) => Number.isFinite(sol[a]))) free.forEach((i, a) => { dir[i] = sol[a]; });
      else free.forEach((i) => { dir[i] = cur.g[i]; });
      // ascent along the direction, projected onto λ ≥ 0, with backtracking
      let t = 1, accepted = false;
      const trial = new Float64Array(m);
      for (let bt = 0; bt < 60; bt++) {
        for (let i = 0; i < m; i++) trial[i] = Math.max(0, lam[i] + t * dir[i]);
        const nxt = evalAt(trial, false);
        if (nxt.W >= cur.W - 1e-14 * Math.abs(cur.W)) {
          let moved = 0;
          for (let i = 0; i < m; i++) moved = Math.max(moved, Math.abs(trial[i] - lam[i]));
          lam.set(trial);
          accepted = moved > 0;
          break;
        }
        t *= 0.5;
      }
      cur = evalAt(lam, true);
      if (!accepted) break;
    }
    evalAt(lam, false);
    return Float64Array.from(x);
  }
}

/** Gaussian elimination with partial pivoting for a small dense system; null if singular. */
function solveSmall(A: Float64Array, b: Float64Array, k: number): Float64Array | null {
  const M = Float64Array.from(A), x = Float64Array.from(b);
  for (let c = 0; c < k; c++) {
    let piv = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(M[r * k + c]) > Math.abs(M[piv * k + c])) piv = r;
    if (Math.abs(M[piv * k + c]) < 1e-300) return null;
    if (piv !== c) {
      for (let j = 0; j < k; j++) [M[c * k + j], M[piv * k + j]] = [M[piv * k + j], M[c * k + j]];
      [x[c], x[piv]] = [x[piv], x[c]];
    }
    for (let r = c + 1; r < k; r++) {
      const f = M[r * k + c] / M[c * k + c];
      for (let j = c; j < k; j++) M[r * k + j] -= f * M[c * k + j];
      x[r] -= f * x[c];
    }
  }
  for (let c = k - 1; c >= 0; c--) {
    let s = x[c];
    for (let j = c + 1; j < k; j++) s -= M[c * k + j] * x[j];
    x[c] = s / M[c * k + c];
  }
  return x;
}
