/** Small helpers for symmetric stress tensors stored as [xx, yy, zz, xy, yz, zx]. */
import type { Vec3 } from './mesh';

export function vonMises6(s: ArrayLike<number>, o = 0): number {
  const a = s[o], b = s[o + 1], c = s[o + 2], xy = s[o + 3], yz = s[o + 4], zx = s[o + 5];
  const v = 0.5 * ((a - b) ** 2 + (b - c) ** 2 + (c - a) ** 2) + 3 * (xy * xy + yz * yz + zx * zx);
  return v > 0 ? Math.sqrt(v) : 0;
}

/**
 * Equivalent stress of the pressure-dependent paraboloid criterion for polymers (Raghava, Caddell & Yeh 1973):
 * σv² + (r − 1) σt I1 − r σt² = 0 with r = σc / σt; solved for σt:
 * σeq = ((r − 1) I1 + √((r − 1)² I1² + 4 r σv²)) / (2 r). Equal to σ in uniaxial tension, to σ / r in uniaxial
 * compression and to von Mises for r = 1. Homogeneous of degree 1 in σ (load factors scale it linearly).
 */
export function equivalentStress(s: ArrayLike<number>, o = 0, r = 1): number {
  const vm = vonMises6(s, o);
  if (r === 1) return vm;
  const i1 = (r - 1) * (s[o] + s[o + 1] + s[o + 2]);
  return (i1 + Math.sqrt(i1 * i1 + 4 * r * vm * vm)) / (2 * r);
}

/** Principal values (descending) of a symmetric 3x3 tensor, analytic (trigonometric) method. */
export function principal3(s: ArrayLike<number>, o = 0): [number, number, number] {
  const a = s[o], b = s[o + 1], c = s[o + 2], d = s[o + 3], e = s[o + 4], f = s[o + 5];
  const p1 = d * d + e * e + f * f;
  if (p1 <= 1e-30 * (a * a + b * b + c * c + 1e-300)) {
    const v = [a, b, c].sort((x, y) => y - x);
    return [v[0], v[1], v[2]];
  }
  const q = (a + b + c) / 3;
  const p2 = (a - q) ** 2 + (b - q) ** 2 + (c - q) ** 2 + 2 * p1;
  const p = Math.sqrt(p2 / 6);
  const B0 = (a - q) / p, B1 = (b - q) / p, B2 = (c - q) / p, B3 = d / p, B4 = e / p, B5 = f / p;
  // det(B) / 2 with B = [[B0,B3,B5],[B3,B1,B4],[B5,B4,B2]]
  const r = (B0 * (B1 * B2 - B4 * B4) - B3 * (B3 * B2 - B4 * B5) + B5 * (B3 * B4 - B1 * B5)) / 2;
  const phi = r <= -1 ? Math.PI / 3 : r >= 1 ? 0 : Math.acos(r) / 3;
  const e1 = q + 2 * p * Math.cos(phi);
  const e3 = q + 2 * p * Math.cos(phi + (2 * Math.PI) / 3);
  return [e1, 3 * q - e1 - e3, e3];
}

/**
 * Stresses on the layer plane for build direction b (unit): normal stress σn = bᵀσb and the
 * magnitude of the shear stress τ on that plane.
 */
export function layerStress(s: ArrayLike<number>, o: number, b: Vec3): { sn: number; tau: number } {
  const t0 = s[o] * b[0] + s[o + 3] * b[1] + s[o + 5] * b[2];
  const t1 = s[o + 3] * b[0] + s[o + 1] * b[1] + s[o + 4] * b[2];
  const t2 = s[o + 5] * b[0] + s[o + 4] * b[1] + s[o + 2] * b[2];
  const sn = t0 * b[0] + t1 * b[1] + t2 * b[2];
  const tau2 = t0 * t0 + t1 * t1 + t2 * t2 - sn * sn;
  return { sn, tau: tau2 > 0 ? Math.sqrt(tau2) : 0 };
}

/** Ratio of tensile to shear strength of a layer interface (as for von Mises: √3). */
export const LAYER_SHEAR_WEIGHT = 3;

/**
 * Layer adhesion stress: combination of tension across the layers and shear along them,
 * √(max(σn,0)² + 3τ²) – quadratic delamination criterion with a shear strength of the interface of
 * (tensile strength)/√3, like the bulk material under von Mises. Compression across layers is harmless.
 */
export function layerEquivalent(s: ArrayLike<number>, o: number, b: Vec3): number {
  const { sn, tau } = layerStress(s, o, b);
  return layerEq(sn, tau);
}

export function layerEq(sn: number, tau: number): number {
  const t = sn > 0 ? sn : 0;
  return Math.sqrt(t * t + LAYER_SHEAR_WEIGHT * tau * tau);
}
