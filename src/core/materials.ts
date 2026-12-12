/** Material families; more can follow later (e.g. wood, elastomers – both need models beyond linear isotropic). */
export type MaterialCategory = 'plastic' | 'metal';
/** manufacturing process of plastics: FDM (layers + infill) or resin printing (SLA/DLP, dense, nearly isotropic) */
export type PlasticProcess = 'fdm' | 'resin';
export const MATERIAL_CATEGORIES: readonly MaterialCategory[] = ['plastic', 'metal'];

export interface Material {
  id: string;
  name: string;
  category: MaterialCategory;
  /** plastics only */
  process?: PlasticProcess;
  /** Young's modulus, MPa */
  E: number;
  /** Poisson's ratio */
  nu: number;
  /** density, g/cm³ */
  density: number;
  /**
   * strength of the bulk material, MPa: for plastics the tensile strength, for metals the yield strength Rp0.2
   * (minimum value of the standard)
   */
  strength: number;
  /**
   * knock-down factor (0..1), applied to strength: for plastics it covers print quality and scatter; metals use 1,
   * the minimum yield strength already is a safe characteristic value
   */
  reduction: number;
  /**
   * strength across the layers relative to the in-plane strength (0..1), used when a print
   * direction is set (layer adhesion); default DEFAULT_LAYER_FACTOR. Not used for metals.
   */
  layer?: number;
  /**
   * non-linear analysis (plasticity): tensile strength Rm, MPa – for plastics `strength` itself; for metals the
   * minimum value of the standard. Absent: from the default material with the same id, else 1.25 × strength.
   */
  ultimate?: number;
  /** non-linear analysis: elongation at break A, % (absent: default material with the same id, else 5 %) */
  elongation?: number;
  /**
   * ratio of compressive to tensile strength σc / σt (≥ 1) of the pressure-dependent yield criterion
   * (tensor.equivalentStress). Absent: default material with the same id, else PLASTIC_COMPRESSION for plastics, 1 for metals.
   */
  compression?: number;
}

export const DEFAULT_LAYER_FACTOR = 0.6;

/**
 * Default materials, editable in the UI. Typical values (data sheet or standard), no guarantee. The first four are
 * the original FDM plastics (values unchanged). Not included on purpose: TPU (strongly non-linear) and wood (strongly
 * anisotropic) – a linear isotropic calculation would be misleading.
 */
export const DEFAULT_MATERIALS: readonly Material[] = [
  // PLA: σc/σt ≈ 1.4–1.6 for PLA (compressive yield clearly above the tensile strength), 1.45 a mid value; elongation
  // at break 7.5 % = Bambu Lab PLA Basic TDS V3.0 across the layers (Z), the weaker direction (flat: 12.2 %)
  { id: 'pla', name: 'PLA', category: 'plastic', process: 'fdm', E: 3500, nu: 0.35, density: 1.24, strength: 50, reduction: 0.5, layer: 0.6, elongation: 7.5, compression: 1.45 },
  // tough PLA: elongation at break of annealed bars printed flat (Bambu Lab PLA Basic TDS V3.0, X-Y: 12.2 %); best fit of
  // the ES101 bracket test with the PLA stiffness and strength above. Optimistic across the layers.
  { id: 'pla-tough', name: 'PLA zäh (Bambu Basic)', category: 'plastic', process: 'fdm', E: 3500, nu: 0.35, density: 1.24, strength: 50, reduction: 0.5, layer: 0.6, elongation: 12.2, compression: 1.45 },
  { id: 'petg', name: 'PETG', category: 'plastic', process: 'fdm', E: 2000, nu: 0.38, density: 1.27, strength: 45, reduction: 0.5, layer: 0.7, elongation: 8 },
  { id: 'abs', name: 'ABS', category: 'plastic', process: 'fdm', E: 2100, nu: 0.35, density: 1.04, strength: 38, reduction: 0.5, layer: 0.5, elongation: 5 },
  { id: 'asa', name: 'ASA', category: 'plastic', process: 'fdm', E: 2000, nu: 0.35, density: 1.07, strength: 40, reduction: 0.5, layer: 0.5, elongation: 5 },
  { id: 'pc', name: 'PC', category: 'plastic', process: 'fdm', E: 2300, nu: 0.37, density: 1.2, strength: 60, reduction: 0.5, layer: 0.6, elongation: 6 },
  { id: 'pa12', name: 'PA12 (Nylon)', category: 'plastic', process: 'fdm', E: 1500, nu: 0.39, density: 1.02, strength: 45, reduction: 0.5, layer: 0.7, elongation: 15 },
  { id: 'pa-cf', name: 'PA-CF', category: 'plastic', process: 'fdm', E: 5000, nu: 0.35, density: 1.15, strength: 70, reduction: 0.5, layer: 0.5, elongation: 3 },
  { id: 'pla-cf', name: 'PLA-CF', category: 'plastic', process: 'fdm', E: 5000, nu: 0.35, density: 1.29, strength: 45, reduction: 0.5, layer: 0.5, elongation: 2 },
  { id: 'pp', name: 'PP', category: 'plastic', process: 'fdm', E: 1100, nu: 0.42, density: 0.9, strength: 27, reduction: 0.5, layer: 0.6, elongation: 30 },
  { id: 'resin', name: 'Standard-Resin (SLA/DLP)', category: 'plastic', process: 'resin', E: 2500, nu: 0.35, density: 1.15, strength: 50, reduction: 0.5, layer: 0.9, elongation: 6 },
  { id: 'resin-tough', name: 'Tough-Resin', category: 'plastic', process: 'resin', E: 1700, nu: 0.38, density: 1.12, strength: 40, reduction: 0.5, layer: 0.9, elongation: 15 },
  // metals: strength = minimum yield strength Rp0.2, reduction 1, no layer factor
  { id: 's235', name: 'Baustahl S235', category: 'metal', E: 210000, nu: 0.3, density: 7.85, strength: 235, reduction: 1, ultimate: 360, elongation: 26 },
  { id: 's355', name: 'Baustahl S355', category: 'metal', E: 210000, nu: 0.3, density: 7.85, strength: 355, reduction: 1, ultimate: 470, elongation: 22 },
  // 1.4301: 210 MPa = hot-rolled plate (cold-rolled strip ≥ 230 MPa), the lower value
  { id: '1.4301', name: 'Edelstahl 1.4301 (V2A)', category: 'metal', E: 200000, nu: 0.3, density: 7.9, strength: 210, reduction: 1, ultimate: 520, elongation: 45 },
  { id: 'al6061', name: 'Aluminium EN AW-6061-T6', category: 'metal', E: 69000, nu: 0.33, density: 2.7, strength: 240, reduction: 1, ultimate: 260, elongation: 8 },
  { id: 'al6082', name: 'Aluminium EN AW-6082-T6', category: 'metal', E: 70000, nu: 0.33, density: 2.7, strength: 250, reduction: 1, ultimate: 295, elongation: 8 },
  // CuZn39Pb3 R430: the minimum Rp0.2 depends on the bar diameter; 250 MPa is the typical value
  { id: 'cuzn39pb3', name: 'Messing CuZn39Pb3 (R430)', category: 'metal', E: 97000, nu: 0.35, density: 8.47, strength: 250, reduction: 1, ultimate: 430, elongation: 12 },
  { id: 'ti64', name: 'Titan Ti-6Al-4V', category: 'metal', E: 114000, nu: 0.34, density: 4.43, strength: 830, reduction: 1, ultimate: 895, elongation: 10 },
];

/** Category and process of a material saved by an older version (no category): from the default with the same id, else FDM plastic. */
export function withCategory<T extends Omit<Material, 'category'> & { category?: MaterialCategory }>(m: T): Material {
  if (m.category) return m as Material;
  const d = DEFAULT_MATERIALS.find((x) => x.id === m.id);
  return d ? { ...m, category: d.category, ...(d.process ? { process: d.process } : {}) } : { ...m, category: 'plastic', process: 'fdm' };
}

/** 3D printing (print direction, print bed, layer check) applies to plastics only. */
export function printable(m: Pick<Material, 'category'>): boolean {
  return m.category === 'plastic';
}

/** FDM plastic: walls & infill can be set. */
export function isFdm(m: Pick<Material, 'category' | 'process'>): boolean {
  return m.category === 'plastic' && (m.process ?? 'fdm') === 'fdm';
}

/**
 * Flow curve of the non-linear analysis (von Mises plasticity, isotropic hardening): linear elastic up to the yield
 * stress, linear hardening to the tensile strength Rm, then constant up to fracture.
 * - Metals: yield = Rp0.2 (`strength`), Rm from the standard, uniform elongation ≈ A / 2.
 * - Plastics: no sharp yield point; elastic up to 0.8·Rm, Rm reached at 1.5 % plastic strain (typical FDM
 *   stress–strain curve; necking / crazing afterwards is smeared as constant stress up to the elongation at break).
 * All values are characteristic material values without the knock-down `reduction`.
 */
export interface FlowCurve {
  /** yield stress, MPa */
  yield: number;
  /** tensile strength Rm, MPa */
  ultimate: number;
  /** equivalent plastic strain at which Rm is reached */
  epsU: number;
  /** equivalent plastic strain at fracture (elongation at break minus the elastic part) */
  epsF: number;
  /** compressive / tensile strength ratio of the yield criterion (1: von Mises) */
  ratio: number;
}

/**
 * σc / σt of plastics without own value. Glassy polymers yield about 1.2–1.4 times higher in compression than in
 * tension (Raghava, Caddell & Yeh 1973; Kinloch & Young, Fracture Behaviour of Polymers); printed parts lose
 * more of their tensile strength to pores and weak bonds than of their compressive strength, so the lower end of
 * the range is a conservative default.
 */
export const PLASTIC_COMPRESSION = 1.3;

/** compressive / tensile strength ratio of a material (1 for metals: von Mises) */
export function compressionRatio(m: Material): number {
  const d = DEFAULT_MATERIALS.find((x) => x.id === m.id);
  const r = m.compression ?? d?.compression ?? (m.category === 'metal' ? 1 : PLASTIC_COMPRESSION);
  return Number.isFinite(r) ? Math.max(1, r) : 1;
}

export function flowCurve(m: Material): FlowCurve {
  const d = DEFAULT_MATERIALS.find((x) => x.id === m.id);
  const A = (m.elongation ?? d?.elongation ?? 5) / 100;
  if (m.category === 'metal') {
    const ultimate = Math.max(m.strength, m.ultimate ?? d?.ultimate ?? 1.25 * m.strength);
    const epsF = Math.max(0.002, A - ultimate / m.E);
    return { yield: m.strength, ultimate, epsU: Math.max(0.001, Math.min(epsF, A / 2)), epsF, ratio: compressionRatio(m) };
  }
  const ultimate = m.strength;
  const epsF = Math.max(0.002, A - ultimate / m.E);
  return { yield: 0.8 * ultimate, ultimate, epsU: Math.min(0.015, epsF), epsF, ratio: compressionRatio(m) };
}

/**
 * Fracture strain relative to uniaxial tension as a function of the stress triaxiality η = σm / σvm (ductile
 * fracture locus). Void growth (Rice & Tracey 1969) makes the strain to fracture fall exponentially with η:
 * εf(η) = εf(⅓) · exp(−1.5 (η − ⅓)) for η ≥ 0. In the compression-shear range −⅓ < η < 0 the strain to fracture
 * rises steeply and without bound towards η = −⅓ (Bao & Wierzbicki 2004/2005: εf ∝ (1 + 3η)^−0.46, continuous at
 * η = 0); at and below η = −⅓ no ductile fracture occurs (cut-off), the material only flows. Calibrated at
 * uniaxial tension (η = ⅓), where the elongation at break is measured, the factor is 1 there.
 */
export function fractureStrainFactor(eta: number): number {
  if (!(eta > -1 / 3)) return Infinity;
  if (eta >= 0) return Math.exp(-1.5 * (eta - 1 / 3));
  return Math.exp(0.5) * Math.pow(1 + 3 * eta, -0.46);
}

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
