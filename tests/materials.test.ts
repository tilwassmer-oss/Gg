/** Material categories, new default materials, migration of stored lists, 3D printing only for plastics. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_MATERIALS, isFdm, printable, withCategory, type Material } from '../src/core/materials';
import { MATERIALS_VERSION, migrateMaterials, validMaterial } from '../src/app/storage';
import { analysisPrint, layerDirection, PRINT_PRESETS, samePrint } from '../src/app/printSetup';
import { comparedMaterials } from '../src/app/ResultScreen';
import { decodeProject, encodeProject, type ProjectData } from '../src/app/project';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { boxMesh } from '../src/core/mesh';

const byId = (id: string) => DEFAULT_MATERIALS.find((m) => m.id === id)!;
const std = PRINT_PRESETS.standard;

describe('default materials', () => {
  it('have unique ids, pass validation and have a category', () => {
    const ids = DEFAULT_MATERIALS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of DEFAULT_MATERIALS) {
      expect(validMaterial(m), m.id).toBe(true);
      expect(['plastic', 'metal']).toContain(m.category);
    }
  });
  it('metals: reduction 1, no layer factor, no process; plastics: a process', () => {
    const metals = DEFAULT_MATERIALS.filter((m) => m.category === 'metal');
    expect(metals.length).toBe(7);
    for (const m of metals) {
      expect(m.reduction).toBe(1);
      expect(m.layer).toBeUndefined();
      expect(m.process).toBeUndefined();
    }
    for (const m of DEFAULT_MATERIALS.filter((x) => x.category === 'plastic')) expect(['fdm', 'resin']).toContain(m.process);
  });
  it('the original four plastics are unchanged', () => {
    expect(byId('pla')).toMatchObject({ E: 3500, nu: 0.35, density: 1.24, strength: 50, reduction: 0.5, layer: 0.6, process: 'fdm' });
    expect(byId('petg')).toMatchObject({ E: 2000, nu: 0.38, density: 1.27, strength: 45, reduction: 0.5, layer: 0.7 });
    expect(byId('abs')).toMatchObject({ E: 2100, strength: 38, layer: 0.5 });
    expect(byId('asa')).toMatchObject({ E: 2000, strength: 40, layer: 0.5 });
  });
  it('rejects unknown categories and processes, accepts entries without category', () => {
    const { category: _c, process: _p, ...old } = byId('pla');
    expect(validMaterial(old)).toBe(true);
    expect(validMaterial({ ...byId('pla'), category: 'wood' as Material['category'] })).toBe(false);
    expect(validMaterial({ ...byId('pla'), process: 'sls' as Material['process'] })).toBe(false);
  });
});

describe('migration of a stored list', () => {
  // as saved by the previous version: four plastics, no category, the user raised the PLA strength
  const old = ['pla', 'petg', 'abs', 'asa'].map((id) => {
    const { category: _c, process: _p, ...m } = byId(id);
    return id === 'pla' ? { ...m, strength: 55 } : m;
  });
  it('keeps the user values, adds categories, appends the new defaults', () => {
    const list = migrateMaterials(old, 1);
    expect(list.slice(0, 4).map((m) => m.id)).toEqual(['pla', 'petg', 'abs', 'asa']);
    expect(list[0].strength).toBe(55);
    for (const m of list.slice(0, 4)) expect(m).toMatchObject({ category: 'plastic', process: 'fdm' });
    expect(list.map((m) => m.id).sort()).toEqual(DEFAULT_MATERIALS.map((m) => m.id).sort());
    expect(list.find((m) => m.id === 's235')).toEqual(byId('s235'));
  });
  it('a list of the current version is not extended again', () => {
    expect(migrateMaterials(migrateMaterials(old, 1).slice(0, 5), MATERIALS_VERSION)).toHaveLength(5);
  });
  it('unknown materials (own entries) become FDM plastics', () => {
    expect(withCategory({ ...old[0], id: 'mine' })).toMatchObject({ category: 'plastic', process: 'fdm' });
  });
});

describe('3D printing only for plastics', () => {
  const state = { printed: true, fillEnabled: true, fill: std };
  it('FDM plastic: print direction and fill are used', () => {
    expect(analysisPrint({ ...state, material: byId('pla') })).toEqual(std);
    expect(layerDirection(byId('pla'), true, [0, 0, 2])).toEqual([0, 0, 1]);
  });
  it('metal: neither print nor print direction, even with 3D print and infill switched on', () => {
    expect(printable(byId('s235'))).toBe(false);
    expect(analysisPrint({ ...state, material: byId('s235') })).toBeNull();
    expect(layerDirection(byId('s235'), true, [0, 0, 1])).toBeNull();
  });
  it('resin: print direction yes (layers), infill no', () => {
    expect(isFdm(byId('resin'))).toBe(false);
    expect(analysisPrint({ ...state, material: byId('resin') })).toBeNull();
    expect(layerDirection(byId('resin'), true, [1, 0, 0])).toEqual([1, 0, 0]);
  });
  it('switching back to a plastic restores the settings (they are kept, only not applied)', () => {
    const seq = ['pla', 's235', 'petg'].map((id) => analysisPrint({ ...state, material: byId(id) }));
    expect(seq).toEqual([std, null, std]);
  });
  it('result validity: plastic with infill → metal invalidates, PLA → PETG solid does not', () => {
    expect(samePrint(analysisPrint({ ...state, material: byId('pla') }), analysisPrint({ ...state, material: byId('s235') }))).toBe(false);
    const solid = { ...state, fillEnabled: false };
    expect(samePrint(analysisPrint({ ...solid, material: byId('pla') }), analysisPrint({ ...solid, material: byId('petg') }))).toBe(true);
  });
});

describe('material comparison', () => {
  it('shows the category of the current material by default, all on request', () => {
    const list = [...DEFAULT_MATERIALS];
    const same = comparedMaterials(list, byId('pla'), false);
    expect(same.every((m) => m.category === 'plastic')).toBe(true);
    expect(same.map((m) => m.id)).toContain('resin');
    expect(comparedMaterials(list, byId('s355'), false).every((m) => m.category === 'metal')).toBe(true);
    expect(comparedMaterials(list, byId('pla'), true)).toHaveLength(list.length);
  });
});

describe('project files', () => {
  const base = (material: ProjectData['material']): ProjectData => ({
    name: 'x', mesh: boxMesh([0, 0, 0], [10, 10, 10]), bodies: 1, material, limits: DEFAULT_LIMITS, mode: 'fast',
    selfWeight: true, supports: [], loads: [], result: null,
  });
  it('the category survives saving and loading', async () => {
    const q = await decodeProject(await encodeProject(base({ ...byId('al6082') })));
    expect(q.material).toMatchObject({ category: 'metal', id: 'al6082' });
  });
  it('a material of an older file without category is derived like a stored one', async () => {
    const { category: _c, process: _p, ...old } = byId('petg');
    const q = await decodeProject(await encodeProject(base(old as Material)));
    expect(withCategory(q.material)).toMatchObject({ category: 'plastic', process: 'fdm' });
  });
});

describe('material texts', () => {
  it('every default material has a name and a short description in German and English', async () => {
    const { dictionaries } = await import('../src/i18n');
    for (const lang of ['de', 'en'] as const) {
      const d = dictionaries[lang] as Record<string, string>;
      for (const m of DEFAULT_MATERIALS) {
        expect(d[`mat.${m.id}`], `${lang} ${m.id}`).toBeTruthy();
        const desc = d[`mat.${m.id}.desc`];
        expect(desc, `${lang} ${m.id}.desc`).toBeTruthy();
        // one or two short statements
        expect(desc.split(/[.!]\s/).length).toBeLessThanOrEqual(2);
        expect(desc.length).toBeLessThan(110);
      }
    }
  });
});
