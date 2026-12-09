export interface Material {
  id: string;
  name: string;
  /** Young's modulus, MPa */
  E: number;
  /** Poisson's ratio */
  nu: number;
  /** density, g/cm³ */
  density: number;
  /** tensile strength of the bulk material, MPa */
  strength: number;
  /** knock-down factor for printed parts (0..1), applied to strength */
  reduction: number;
  /**
   * strength across the layers relative to the in-plane strength (0..1), used when a print
   * direction is set (layer adhesion); default DEFAULT_LAYER_FACTOR
   */
  layer?: number;
}

export const DEFAULT_LAYER_FACTOR = 0.6;

/** Conservative default values; editable in the UI. */
export const DEFAULT_MATERIALS: readonly Material[] = [
  { id: 'pla', name: 'PLA', E: 3500, nu: 0.35, density: 1.24, strength: 50, reduction: 0.5, layer: 0.6 },
  { id: 'petg', name: 'PETG', E: 2000, nu: 0.38, density: 1.27, strength: 45, reduction: 0.5, layer: 0.7 },
  { id: 'abs', name: 'ABS', E: 2100, nu: 0.35, density: 1.04, strength: 38, reduction: 0.5, layer: 0.5 },
  { id: 'asa', name: 'ASA', E: 2000, nu: 0.35, density: 1.07, strength: 40, reduction: 0.5, layer: 0.5 },
];

export function allowableStress(m: Material): number {
  return m.strength * m.reduction;
}

/** Allowable stress across the layers (normal + shear on the layer plane), MPa. */
export function layerAllowable(m: Material): number {
  return allowableStress(m) * (m.layer ?? DEFAULT_LAYER_FACTOR);
}

/** g/cm³ -> t/mm³ (consistent with mm, N, MPa, s) */
export function densityToTonPerMm3(gPerCm3: number): number {
  return gPerCm3 * 1e-9;
}

export const G_MM_S2 = 9810;
export const G_N_PER_KG = 9.81;
