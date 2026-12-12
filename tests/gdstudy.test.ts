import { describe, expect, it } from 'vitest';
import { dequantize, paretoFront, quantize, STUDY_MAX, studyCount, studyVariants } from '../src/core/gd/study';

describe('GD v2 study: variants, Pareto front, stored densities', () => {
  it('combines values × rMin × material, at most 12', () => {
    const v = studyVariants({ mode: 'stiff', values: [0.5, 0.15, 0.25], rMins: [null, 2], materials: ['pla'] });
    expect(v.length).toBe(6);
    expect(v.map((x) => x.value)).toEqual([0.15, 0.25, 0.5, 0.15, 0.25, 0.5]);
    expect(v[3].rMin).toBe(2);
    const big = { mode: 'light' as const, values: [1.5, 2, 3], rMins: [null, 2], materials: ['a', 'b', 'c'] };
    expect(studyCount(big)).toBe(18);
    expect(studyVariants(big).length).toBe(STUDY_MAX);
  });

  it('marks the variants no other beats in mass and safety', () => {
    const f = paretoFront([
      { mass: 10, sf: 2 }, // front
      { mass: 12, sf: 1.8 }, // dominated by the first
      { mass: 15, sf: 3 }, // front
      { mass: 15, sf: 3 }, // equal to the one before: both stay
      { mass: 8, sf: null }, // no check
      { mass: 20, sf: 2.5 }, // dominated by 15/3
    ]);
    expect(f).toEqual([true, false, true, true, false, false]);
  });

  it('stores densities as bytes within 1/510', () => {
    const r = Float64Array.from({ length: 1000 }, (_, i) => (i / 999) ** 2);
    const back = dequantize(quantize(r));
    for (let i = 0; i < r.length; i++) expect(Math.abs(back[i] - r[i])).toBeLessThanOrEqual(1 / 510 + 1e-9);
    expect(quantize([-1, 2])).toEqual(Uint8Array.of(0, 255));
  });
});
