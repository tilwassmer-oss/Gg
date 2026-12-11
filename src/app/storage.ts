import { DEFAULT_LIMITS, type Limits } from '../core/evaluate';
import { DEFAULT_LAYER_FACTOR, DEFAULT_MATERIALS, MATERIAL_CATEGORIES, withCategory, type Material } from '../core/materials';

const KEY_MAT = 'printcheck.materials.v1';
const KEY_MAT_VERSION = 'printcheck.materials.version';
/** 1 (or absent): PLA/PETG/ABS/ASA without category; 2: categories, metals, more plastics */
export const MATERIALS_VERSION = 2;
const KEY_LIM = 'printcheck.limits.v1';

function load<T>(key: string, fallback: T, valid: (v: unknown) => boolean): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    return valid(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* ignore quota / private mode */
  }
}

/** Plausible material values; entries of older versions without category are accepted (see withCategory). */
export function validMaterial(m: Omit<Material, 'category'> & { category?: string; process?: string }): boolean {
  return !!m && typeof m.id === 'string' && m.E > 0 && m.nu >= 0 && m.nu < 0.5 && m.density > 0 && m.strength > 0 &&
    m.reduction > 0 && m.reduction <= 1 && (m.layer === undefined || (m.layer > 0 && m.layer <= 1)) &&
    (m.elongation === undefined || (m.elongation > 0 && m.elongation <= 200)) &&
    (m.compression === undefined || (m.compression >= 1 && m.compression <= 5)) &&
    (m.category === undefined || (MATERIAL_CATEGORIES as readonly string[]).includes(m.category)) &&
    (m.process === undefined || m.process === 'fdm' || m.process === 'resin');
}

/**
 * Stored list → current list: the user's values stay; category/process come from the default with the same id (else FDM
 * plastic); plastics get a layer factor; default materials added since the stored version are appended.
 */
export function migrateMaterials(stored: (Omit<Material, 'category'> & { category?: Material['category'] })[], version: number): Material[] {
  const list = stored.map((x) => {
    const m = withCategory(x);
    return m.category === 'plastic'
      ? { ...m, layer: m.layer ?? DEFAULT_MATERIALS.find((d) => d.id === m.id)?.layer ?? DEFAULT_LAYER_FACTOR }
      : m;
  });
  if (version < MATERIALS_VERSION) {
    for (const d of DEFAULT_MATERIALS) if (!list.some((m) => m.id === d.id)) list.push({ ...d });
  }
  return list;
}

export function loadMaterials(): Material[] {
  const stored = load<Material[] | null>(KEY_MAT, null, (v) => Array.isArray(v) && v.length > 0 && v.every((m) => validMaterial(m as Material)));
  if (!stored) return DEFAULT_MATERIALS.map((m) => ({ ...m }));
  const version = load<number>(KEY_MAT_VERSION, 1, (v) => typeof v === 'number');
  return migrateMaterials(stored, version);
}
export const saveMaterials = (m: Material[]) => {
  save(KEY_MAT, m);
  save(KEY_MAT_VERSION, MATERIALS_VERSION);
};
export const loadLimits = (): Limits =>
  load(KEY_LIM, { ...DEFAULT_LIMITS }, (v) => {
    const l = v as Limits;
    return l && l.green > 0 && l.yellow > 0 && l.green >= l.yellow;
  });
export const saveLimits = (l: Limits) => save(KEY_LIM, l);
