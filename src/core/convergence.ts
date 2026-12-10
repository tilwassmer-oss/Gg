/**
 * Automatic convergence band (review D2.3).
 *
 * The same case is computed on three voxel sizes. A quantity q (e.g. the utilisation 1/SF) is assumed to behave like
 * q(h) = q* + C·h^p. From three levels the observed order p follows, and with it a Richardson estimate of the
 * mesh-independent value q*. Three patterns are distinguished:
 * - converged: all levels agree within `tol` → the result is mesh independent
 * - converging: monotone with p > P_MIN → band between the reported value and the extrapolated q*
 * - diverging: monotone, the differences do not shrink (p ≤ P_MIN) → typical of a singularity (sharp inner corner):
 *   the peak keeps growing under refinement and has no finite limit
 * - oscillating: not monotone (or no clear trend) → band = spread of the levels, no extrapolation
 */

export interface LevelValue {
  /** voxel size, mm */
  h: number;
  value: number;
}

export type ConvKind = 'converged' | 'converging' | 'diverging' | 'oscillating';

export interface Band {
  kind: ConvKind;
  /** lower / upper end of the band for the reported value; hi = Infinity for 'diverging' when q grows */
  lo: number;
  hi: number;
  /** Richardson estimate of the mesh-independent value ('converging' only) */
  extrapolated: number | null;
  /** observed order of convergence (monotone cases), null otherwise */
  order: number | null;
  /** (max − min) / |reported| over the levels */
  spread: number;
}

/**
 * Agreement below which the levels count as converged. The voxel peak stress scatters by about 3–5 % with the
 * position of the grid alone (staircase surface), so a tighter limit would only measure that scatter.
 */
export const CONV_TOL = 0.05;

/** Below this observed order the differences hardly shrink: treated as non-convergent (singular). */
export const P_MIN = 0.3;
/**
 * Upper cap for the order used in the extrapolation. Linear hexahedra converge with about p = 1…2 in the stresses;
 * a higher observed order is mostly noise and would make the band look narrower than it is.
 */
export const P_MAX = 2;

/** Ratio of the successive differences for order p, levels sorted coarse → fine (h1 > h2 > h3). */
function diffRatio(h1: number, h2: number, h3: number, p: number): number {
  if (Math.abs(p) < 1e-9) return Math.log(h3 / h2) / Math.log(h2 / h1);
  return (h3 ** p - h2 ** p) / (h2 ** p - h1 ** p);
}

/** Observed order from d2/d1 (bisection; the ratio decreases monotonically with p). */
export function observedOrder(h1: number, h2: number, h3: number, ratio: number): number {
  let lo = -4, hi = 8;
  if (ratio >= diffRatio(h1, h2, h3, lo)) return lo;
  if (ratio <= diffRatio(h1, h2, h3, hi)) return hi;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (diffRatio(h1, h2, h3, mid) > ratio) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Band for the reported value `levels[main]` from (at least) three levels. With fewer levels only the spread is
 * returned ('converged' or 'oscillating').
 */
export function convergenceBand(levels: LevelValue[], main: number, tol = CONV_TOL): Band {
  const rep = levels[main].value;
  const vals = levels.map((l) => l.value);
  const min = Math.min(...vals), max = Math.max(...vals);
  const spread = (max - min) / (Math.abs(rep) || 1);
  if (spread < tol) return { kind: 'converged', lo: min, hi: max, extrapolated: null, order: null, spread };
  if (levels.length < 3) return { kind: 'oscillating', lo: min, hi: max, extrapolated: null, order: null, spread };
  const s = [...levels].sort((a, b) => b.h - a.h).slice(-3);
  const [{ h: h1, value: s1 }, { h: h2, value: s2 }, { h: h3, value: s3 }] = s;
  const d1 = s2 - s1, d2 = s3 - s2;
  if (d1 === 0 || d2 === 0 || d1 * d2 < 0) return { kind: 'oscillating', lo: min, hi: max, extrapolated: null, order: null, spread };
  const p = observedOrder(h1, h2, h3, d2 / d1);
  // growth must clearly exceed the grid scatter before it is called a singularity
  if (p <= P_MIN && Math.abs(d2) > tol * Math.abs(rep)) {
    // growing without a limit in the direction of the trend
    const up = d2 > 0;
    return { kind: 'diverging', lo: up ? min : -Infinity, hi: up ? Infinity : max, extrapolated: null, order: p, spread };
  }
  if (p <= P_MIN) return { kind: 'oscillating', lo: min, hi: max, extrapolated: null, order: p, spread };
  const pu = Math.min(p, P_MAX);
  const C = d2 / (h3 ** pu - h2 ** pu);
  const ext = s3 - C * h3 ** pu;
  return { kind: 'converging', lo: Math.min(rep, ext), hi: Math.max(rep, ext), extrapolated: ext, order: p, spread };
}

/**
 * Voxel sizes of the two extra levels for a result with voxel size h and n voxels. Coarse results add one finer and
 * one coarser level (the coarse ones alone would lose thin walls); fine results add two coarser levels, which cost
 * only about half of the main run together.
 */
export function bandLevels(h: number, voxels: number, fineFrom = 50_000): number[] {
  const r = Math.SQRT2;
  return voxels < fineFrom ? [h * r, h / r] : [h * r, h * 2];
}
