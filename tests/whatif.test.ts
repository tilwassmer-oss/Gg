import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { compareMaterials, evaluateScenario } from '../src/core/whatif';
import { beam, facesWithNormal, relErr } from './helpers';

const byId = (id: string) => DEFAULT_MATERIALS.find((x) => x.id === id)!;
const PLA = byId('pla');
const ABS = byId('abs');
const m = beam(100, 10, 10);
const base = {
  mesh: m, mode: 'fast' as const, selfWeight: true,
  fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 3 }],
};

describe('what-if evaluation', () => {
  const r = runAnalysis({ ...base, material: PLA });

  it('reproduces the analysis at the computed load', () => {
    const ev = evaluateScenario(r.data, { kg: 3, material: PLA, limits: DEFAULT_LIMITS });
    expect(ev.maxStress).toBeCloseTo(r.maxStress, 9);
    expect(ev.holdsKg!).toBeCloseTo(r.holdsKg!, 9);
  });

  it('scaling the load equals re-running with the scaled load', () => {
    const r2 = runAnalysis({ ...base, material: PLA, loads: [{ ...base.loads[0], kg: 7.5 }] });
    const ev = evaluateScenario(r.data, { kg: 7.5, material: PLA, limits: DEFAULT_LIMITS });
    expect(relErr(ev.maxStress, r2.maxStress)).toBeLessThan(1e-6);
    expect(relErr(ev.maxDisplacement, r2.maxDisplacement)).toBeLessThan(1e-5);
    expect(ev.rating).toBe(r2.rating);
  });

  it('switching material (same Poisson ratio) equals re-running with that material', () => {
    const r2 = runAnalysis({ ...base, material: ABS });
    const row = compareMaterials(r.data, [ABS], { kg: 3, limits: DEFAULT_LIMITS })[0];
    expect(relErr(row.maxStress, r2.maxStress)).toBeLessThan(1e-6);
    expect(relErr(row.holdsKg!, r2.holdsKg!)).toBeLessThan(1e-6);
    expect(relErr(row.maxDisplacement, r2.maxDisplacement)).toBeLessThan(1e-5);
    expect(relErr(row.massG, r2.massG)).toBeLessThan(1e-9);
  });

  it('at the "holds" load the safety factor is 1', () => {
    const ev = evaluateScenario(r.data, { kg: r.holdsKg!, material: PLA, limits: DEFAULT_LIMITS });
    expect(ev.safetyFactor).toBeCloseTo(1, 6);
    expect(ev.rating).toBe('red');
  });
});
