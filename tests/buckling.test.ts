import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { evaluateScenario, scaleResult } from '../src/core/whatif';
import { beam, facesWithNormal, relErr } from './helpers';

const S235 = DEFAULT_MATERIALS.find((m) => m.id === 's235')!;
const G = 9.81;

describe('linear buckling', () => {
  // clamped–free column 100×4×4: P_cr = π² E I / (4 L²)
  const L = 100, b = 4;
  const m = beam(L, b, b);
  const Pcr = (Math.PI ** 2 * S235.E * b ** 4) / 12 / (4 * L * L);
  const base = {
    mesh: m, material: S235, voxelSize: 1, selfWeight: false,
    fixed: facesWithNormal(m, 0, -1),
  };

  it('Euler column (clamped–free)', () => {
    const r = runAnalysis({ ...base, loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 1, dir: [-1, 0, 0] }], buckling: true });
    const bk = r.data.buckling!.cases[0]!;
    expect(bk.factor).not.toBeNull();
    expect(relErr(bk.factor! * G, Pcr)).toBeLessThan(0.03);
    // mode: lateral deflection, largest at the free end
    expect(bk.point![0]).toBeGreaterThan(0.9 * L);
    const ev = evaluateScenario(r.data, { material: S235, limits: DEFAULT_LIMITS, caseIndex: 0, factor: 1 });
    expect(ev.governing).toBe('buckling');
    expect(ev.holdsFactor).toBeCloseTo(bk.factor! * S235.reduction, 6);
    // material with half the modulus: half the buckling load
    const soft = { ...S235, id: 'soft', E: S235.E / 2 };
    const ev2 = evaluateScenario(r.data, { material: soft, limits: DEFAULT_LIMITS, caseIndex: 0, factor: 1 });
    expect(ev2.bucklingFactor!).toBeCloseTo(bk.factor! / 2, 6);
    // scaled load: same buckling load in kg
    const s = scaleResult(r.data, [4]);
    const ev3 = evaluateScenario(s, { material: S235, limits: DEFAULT_LIMITS, caseIndex: 0, factor: 1 });
    expect(ev3.holdsKg!).toBeCloseTo(ev.holdsKg!, 6);
  }, 60000);

  it('tension does not buckle', () => {
    const r = runAnalysis({ ...base, loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 1, dir: [1, 0, 0] }], buckling: true });
    expect(r.data.buckling!.cases[0]!.factor).toBeNull();
    const ev = evaluateScenario(r.data, { material: S235, limits: DEFAULT_LIMITS, caseIndex: 0, factor: 1 });
    expect(ev.governing).toBe('vm');
  }, 60000);
});
