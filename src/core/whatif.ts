/**
 * "What if" evaluation of a finished analysis without re-solving.
 *
 * The model is linear, so for a total user load `kg` (scaled from the computed load case) and a
 * material with density ρ and modulus E (same Poisson ratio assumed):
 *   σ = ρs·σ_G + λ·σ_L,     u = (ρs·u_G + λ·u_L) · E0/E
 * with λ = kg / kg0 and ρs = ρ/ρ0 (0 if self weight is off). The von Mises stress squared is a
 * quadratic form, stored per node as (Qgg, Qgl, Qll):  vm² = ρs²·Qgg + 2ρsλ·Qgl + λ²·Qll.
 */
import { rate, type Limits, type Rating } from './evaluate';
import { allowableStress, type Material } from './materials';
import type { Vec3 } from './mesh';

export interface ResultData {
  version: 1;
  base: {
    /** material the analysis was run with */
    E: number;
    nu: number;
    density: number;
    /** total user load of the computed case, kg (0 = only self weight) */
    totalKg: number;
    selfWeight: boolean;
    /** part volume, mm³ */
    volume: number;
    voxelSize: number;
    voxels: number;
    dofs: number;
    iterations: number;
    seconds: number;
    warnings: string[];
  };
  grid: { nx: number; ny: number; nz: number; h: number; origin: Vec3; occ: Uint8Array };
  nodes: {
    /** grid node index per FE node */
    grid: Int32Array;
    /** Qgg, Qgl, Qll per node */
    q: Float64Array;
    uG: Float32Array;
    uL: Float32Array;
    /** 1 = node is used for the evaluation (not next to supports / load patches) */
    candidate: Uint8Array;
  };
  display: {
    positions: Float32Array;
    indices: Uint32Array;
    q: Float32Array;
    uG: Float32Array;
    uL: Float32Array;
  };
}

export interface Scenario {
  /** total user load, kg */
  kg: number;
  material: Material;
  limits: Limits;
}

export interface Evaluation {
  allowable: number;
  maxStress: number;
  safetyFactor: number;
  rating: Rating;
  /** total user load at failure (SF = 1), kg; null if there is no user load case */
  holdsKg: number | null;
  failsUnderOwnWeight: boolean;
  weakPoint: Vec3 | null;
  maxDisplacement: number;
  massG: number;
}

export interface Factors {
  lambda: number;
  rhoScale: number;
  eScale: number;
}

export function factors(d: ResultData, sc: Pick<Scenario, 'kg' | 'material'>): Factors {
  return {
    lambda: d.base.totalKg > 0 ? sc.kg / d.base.totalKg : 0,
    rhoScale: d.base.selfWeight ? sc.material.density / d.base.density : 0,
    eScale: d.base.E / sc.material.E,
  };
}

/** von Mises from stored coefficients. */
export function vmFromQ(q: ArrayLike<number>, i: number, f: Factors): number {
  const v = f.rhoScale * f.rhoScale * q[i * 3] + 2 * f.rhoScale * f.lambda * q[i * 3 + 1] + f.lambda * f.lambda * q[i * 3 + 2];
  return v > 0 ? Math.sqrt(v) : 0;
}

/** Displacement magnitude from stored parts. */
export function dispFrom(uG: ArrayLike<number>, uL: ArrayLike<number>, i: number, f: Factors): number {
  const x = (f.rhoScale * uG[i * 3] + f.lambda * uL[i * 3]) * f.eScale;
  const y = (f.rhoScale * uG[i * 3 + 1] + f.lambda * uL[i * 3 + 1]) * f.eScale;
  const z = (f.rhoScale * uG[i * 3 + 2] + f.lambda * uL[i * 3 + 2]) * f.eScale;
  return Math.hypot(x, y, z);
}

export function nodePosition(d: ResultData, n: number): Vec3 {
  const { nx, ny, h, origin } = d.grid;
  const gx = nx + 1, gy = ny + 1;
  const gn = d.nodes.grid[n];
  const i = gn % gx, j = Math.floor(gn / gx) % gy, k = Math.floor(gn / (gx * gy));
  return [origin[0] + i * h, origin[1] + j * h, origin[2] + k * h];
}

export function evaluateScenario(d: ResultData, sc: Scenario): Evaluation {
  const f = factors(d, sc);
  const allowable = allowableStress(sc.material);
  const { q, candidate } = d.nodes;
  const nNodes = candidate.length;
  let maxStress = 0, weak = -1;
  for (let n = 0; n < nNodes; n++) {
    if (!candidate[n]) continue;
    const v = vmFromQ(q, n, f);
    if (v > maxStress) { maxStress = v; weak = n; }
  }
  // failure load factor: smallest μ >= 0 with vm(ρs σG + μ σL) = allowable
  let holdsKg: number | null = null;
  let failsUnderOwnWeight = false;
  const a2 = allowable * allowable;
  if (d.base.totalKg > 0) {
    let best = Infinity;
    for (let n = 0; n < nNodes; n++) {
      if (!candidate[n]) continue;
      const A = q[n * 3 + 2], B = 2 * f.rhoScale * q[n * 3 + 1], C = f.rhoScale * f.rhoScale * q[n * 3];
      if (C >= a2) { best = 0; break; }
      if (A <= 0) continue;
      const mu = (-B + Math.sqrt(B * B - 4 * A * (C - a2))) / (2 * A);
      if (mu < best) best = mu;
    }
    holdsKg = best * d.base.totalKg;
    failsUnderOwnWeight = best === 0;
  } else if (maxStress >= allowable && f.rhoScale > 0) {
    failsUnderOwnWeight = true;
  }
  let maxDisplacement = 0;
  for (let n = 0; n < nNodes; n++) maxDisplacement = Math.max(maxDisplacement, dispFrom(d.nodes.uG, d.nodes.uL, n, f));
  const safetyFactor = maxStress > 0 ? allowable / maxStress : Infinity;
  return {
    allowable,
    maxStress,
    safetyFactor,
    rating: rate(safetyFactor, sc.limits),
    holdsKg,
    failsUnderOwnWeight,
    weakPoint: weak >= 0 ? nodePosition(d, weak) : null,
    maxDisplacement,
    massG: (sc.material.density * d.base.volume) / 1000,
  };
}

export interface MaterialRow extends Evaluation {
  material: Material;
}

export function compareMaterials(d: ResultData, materials: Material[], kg: number, limits: Limits): MaterialRow[] {
  return materials.map((material) => ({ material, ...evaluateScenario(d, { kg, material, limits }) }));
}
