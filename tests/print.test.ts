/** Walls & infill as a deliberate, experimental option (not switched on by the 3D-print toggle). */
import { describe, expect, it } from 'vitest';
import { analysisPrint, DEFAULT_FILL, legacyFillEnabled, PRINT_PRESETS, samePrint } from '../src/app/printSetup';
import { decodeProject, encodeProject, type ProjectData } from '../src/app/project';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { boxMesh } from '../src/core/mesh';

const std = PRINT_PRESETS.standard;
const pla = DEFAULT_MATERIALS[0];

describe('analysis input', () => {
  it('3D print alone keeps the part solid', () => {
    expect(analysisPrint({ material: pla, printed: true, fillEnabled: false, fill: std })).toBeNull();
  });
  it('walls & infill switched on: the fill is passed', () => {
    expect(analysisPrint({ material: pla, printed: true, fillEnabled: true, fill: std })).toEqual(std);
  });
  it('solid preset or no 3D print: nothing passed', () => {
    expect(analysisPrint({ material: pla, printed: true, fillEnabled: true, fill: PRINT_PRESETS.solid })).toBeNull();
    expect(analysisPrint({ material: pla, printed: false, fillEnabled: true, fill: std })).toBeNull();
  });
  it('default fill is the standard preset (start value = fallback when loading)', () => {
    expect(DEFAULT_FILL).toEqual(std);
  });
});

describe('result validity', () => {
  const stored = analysisPrint({ material: pla, printed: true, fillEnabled: true, fill: std });
  it('changing the fill while the option is on invalidates the result', () => {
    expect(samePrint(stored, analysisPrint({ material: pla, printed: true, fillEnabled: true, fill: { wall: 1.2, infill: 0.3 } }))).toBe(false);
    expect(samePrint(stored, analysisPrint({ material: pla, printed: true, fillEnabled: false, fill: std }))).toBe(false);
  });
  it('the print direction does not (it only enters the evaluation), nor does the fill while the option is off', () => {
    // printVec is not part of the analysis input at all
    expect(samePrint(stored, analysisPrint({ material: pla, printed: true, fillEnabled: true, fill: { ...std } }))).toBe(true);
    const solid = analysisPrint({ material: pla, printed: true, fillEnabled: false, fill: std });
    expect(samePrint(solid, analysisPrint({ material: pla, printed: true, fillEnabled: false, fill: PRINT_PRESETS.light }))).toBe(true);
    expect(samePrint(solid, analysisPrint({ material: pla, printed: false, fillEnabled: false, fill: std }))).toBe(true);
  });
});

describe('project files', () => {
  it('older files: fill was used when the part was printed and not solid', () => {
    expect(legacyFillEnabled({ printVec: [0, 0, 1], fill: std })).toBe(true);
    expect(legacyFillEnabled({ printDir: 2, fill: std })).toBe(true);
    expect(legacyFillEnabled({ printVec: [0, 0, 1], printed: false, fill: std })).toBe(false);
    expect(legacyFillEnabled({ printVec: [0, 0, 1], fill: PRINT_PRESETS.solid })).toBe(false);
    expect(legacyFillEnabled({ printVec: [0, 0, 1] })).toBe(false);
    expect(legacyFillEnabled({ fill: std })).toBe(false);
  });
  it('fillEnabled survives saving and loading', async () => {
    const m = boxMesh([0, 0, 0], [10, 10, 10]);
    const p: ProjectData = {
      name: 'x', mesh: m, bodies: 1, material: { ...DEFAULT_MATERIALS[0] }, limits: DEFAULT_LIMITS, mode: 'fast',
      selfWeight: true, supports: [], loads: [],
      settings: { printed: true, printVec: [0, 0, 1], fill: std, fillEnabled: true }, result: null,
    };
    const q = await decodeProject(await encodeProject(p));
    expect(q.settings?.fillEnabled).toBe(true);
    expect(q.settings?.fill).toEqual(std);
  });
});
