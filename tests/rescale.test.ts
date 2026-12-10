/** Keep a result when only load magnitudes change (review D1.3). */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { evaluateScenario, loadScaling, scaleResult, type ScalableLoad } from '../src/core/whatif';
import { beam, facesWithNormal, relErr } from './helpers';

const L = (c: number, magnitude: number, key = 'a'): ScalableLoad => ({ case: c, magnitude, key });

describe('rescale or recompute', () => {
  it('one load per case: any magnitude change rescales that case', () => {
    expect(loadScaling([L(0, 2), L(1, 5, 'b')], [L(0, 3), L(1, 5, 'b')], 2)).toEqual([1.5, 1]);
  });
  it('several loads in a case: same ratio rescales, different ratios recompute', () => {
    expect(loadScaling([L(0, 2), L(0, 4, 'b')], [L(0, 1), L(0, 2, 'b')], 1)).toEqual([0.5]);
    expect(loadScaling([L(0, 2), L(0, 4, 'b')], [L(0, 1), L(0, 4, 'b')], 1)).toBeNull();
  });
  it('anything but a magnitude (region, direction, kind, case, count) recomputes; switching a load to 0 recomputes', () => {
    expect(loadScaling([L(0, 2)], [L(0, 2, 'other')], 1)).toBeNull();
    expect(loadScaling([L(0, 2)], [L(1, 2)], 2)).toBeNull();
    expect(loadScaling([L(0, 2)], [L(0, 2), L(0, 1, 'b')], 1)).toBeNull();
    expect(loadScaling([L(0, 2)], [L(0, 0)], 1)).toBeNull();
    expect(loadScaling([L(0, 2)], [L(0, 2)], 1)).toEqual([1]);
  });

  // tolerance 1e-5: fields are stored as Float32 (relative rounding ~6e-8) and the iterative solver stops at a
  // relative residual, so two separate solves agree only to that order, not bitwise
  it('a rescaled result equals a new analysis (with self weight)', () => {
    const m = beam(80, 10, 8);
    const run = (kg: number) => runAnalysis({
      mesh: m, material: DEFAULT_MATERIALS[0], mode: 'fast', selfWeight: true,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg, dir: [0, 0, -1] }],
    });
    const a = run(2), b = run(3);
    const scaled = scaleResult(a.data, [1.5]);
    const sc = { material: DEFAULT_MATERIALS[0], limits: DEFAULT_LIMITS };
    const ea = evaluateScenario(scaled, sc), eb = evaluateScenario(b.data, sc);
    expect(relErr(ea.safetyFactor, eb.safetyFactor)).toBeLessThan(1e-5);
    expect(relErr(ea.maxDisplacement, eb.maxDisplacement)).toBeLessThan(1e-5);
    expect(relErr(ea.holdsKg!, eb.holdsKg!)).toBeLessThan(1e-5);
    expect(scaled.base.cases[0].totalKg).toBeCloseTo(3, 9);
    expect(relErr(scaled.reactions[0].L[0][2], b.data.reactions[0].L[0][2])).toBeLessThan(1e-5);
  });
});
