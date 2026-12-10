/** Display texts of materials: translated names and short descriptions of the default materials (by id). */
import { dictionaries, getLang, type Key } from '../i18n';
import type { Material } from '../core/materials';

const lookup = (key: string): string | null => (dictionaries[getLang()] as Record<string, string>)[key] ?? null;

/** Name in the current language; own materials (unknown id) keep their stored name. */
export function matName(m: Pick<Material, 'id' | 'name'>): string {
  return lookup(`mat.${m.id}`) ?? m.name;
}

/** One or two plain statements about the material, '' for own materials. */
export function matDesc(m: Pick<Material, 'id'>): string {
  return lookup(`mat.${m.id}.desc`) ?? '';
}

export type { Key };
