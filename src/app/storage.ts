import { DEFAULT_LIMITS, type Limits } from '../core/evaluate';
import { DEFAULT_LAYER_FACTOR, DEFAULT_MATERIALS, type Material } from '../core/materials';

const KEY_MAT = 'printcheck.materials.v1';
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

export function validMaterial(m: Material): boolean {
  return m.E > 0 && m.nu >= 0 && m.nu < 0.5 && m.density > 0 && m.strength > 0 && m.reduction > 0 && m.reduction <= 1 &&
    (m.layer === undefined || (m.layer > 0 && m.layer <= 1));
}

export const loadMaterials = (): Material[] =>
  load(KEY_MAT, DEFAULT_MATERIALS.map((m) => ({ ...m })), (v) => Array.isArray(v) && v.length > 0 && v.every((m) => validMaterial(m as Material)))
    // materials saved by older versions have no layer factor yet
    .map((m) => ({ ...m, layer: m.layer ?? DEFAULT_MATERIALS.find((d) => d.id === m.id)?.layer ?? DEFAULT_LAYER_FACTOR }));
export const saveMaterials = (m: Material[]) => save(KEY_MAT, m);
export const loadLimits = (): Limits =>
  load(KEY_LIM, { ...DEFAULT_LIMITS }, (v) => {
    const l = v as Limits;
    return l && l.green > 0 && l.yellow > 0 && l.green >= l.yellow;
  });
export const saveLimits = (l: Limits) => save(KEY_LIM, l);
