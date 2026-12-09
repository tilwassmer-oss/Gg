import { vonMises } from './hex8';

export type Rating = 'green' | 'yellow' | 'red';

export interface Limits {
  /** safety factor >= green -> green */
  green: number;
  /** safety factor >= yellow -> yellow, else red */
  yellow: number;
}

export const DEFAULT_LIMITS: Limits = { green: 2, yellow: 1.2 };

export function rate(sf: number, limits: Limits = DEFAULT_LIMITS): Rating {
  if (sf >= limits.green) return 'green';
  if (sf >= limits.yellow) return 'yellow';
  return 'red';
}

/** Quadratic form of von Mises squared: Q(a,b) with vm(s)^2 = Q(s,s). */
export function vmBilinear(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number): number {
  const a0 = a[ao], a1 = a[ao + 1], a2 = a[ao + 2];
  const b0 = b[bo], b1 = b[bo + 1], b2 = b[bo + 2];
  return (
    0.5 * ((a0 - a1) * (b0 - b1) + (a1 - a2) * (b1 - b2) + (a2 - a0) * (b2 - b0)) +
    3 * (a[ao + 3] * b[bo + 3] + a[ao + 4] * b[bo + 4] + a[ao + 5] * b[bo + 5])
  );
}

/**
 * Smallest load factor λ >= 0 with vm(sG + λ sL) = allow at any candidate node.
 * sG may be null (no self weight). Returns { lambda, node }; lambda = 0 if self weight alone fails,
 * Infinity if the load produces no stress.
 */
export function failureLoadFactor(
  sG: Float64Array | null, sL: Float64Array, allow: number, candidate: Uint8Array,
): { lambda: number; node: number } {
  const nNodes = sL.length / 6;
  const allow2 = allow * allow;
  let best = Infinity, bestNode = -1;
  for (let n = 0; n < nNodes; n++) {
    if (!candidate[n]) continue;
    const o = n * 6;
    const A = vmBilinear(sL, o, sL, o);
    const C = sG ? vmBilinear(sG, o, sG, o) : 0;
    if (C >= allow2) return { lambda: 0, node: n };
    if (A <= 0) continue;
    const B = sG ? 2 * vmBilinear(sG, o, sL, o) : 0;
    // A λ² + B λ + (C - allow²) = 0, positive root
    const disc = B * B - 4 * A * (C - allow2);
    const lam = (-B + Math.sqrt(disc)) / (2 * A);
    if (lam < best) {
      best = lam;
      bestNode = n;
    }
  }
  return { lambda: best, node: bestNode };
}

/** Max von Mises over candidate nodes. */
export function maxVonMises(s: Float64Array, candidate: Uint8Array): { value: number; node: number } {
  let best = 0, node = -1;
  for (let n = 0; n < s.length / 6; n++) {
    if (!candidate[n]) continue;
    const v = vonMises(s, n * 6);
    if (v > best) {
      best = v;
      node = n;
    }
  }
  return { value: best, node };
}
