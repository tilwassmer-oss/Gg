/** Automatic convergence band (review D2.3): pattern recognition and Richardson extrapolation. */
import { describe, expect, it } from 'vitest';
import { bandLevels, convergenceBand, observedOrder } from '../src/core/convergence';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { exampleBracket } from '../src/app/examples';
import { fromSoup } from '../src/core/mesh';
import { facesWithNormal } from './helpers';

const lv = (f: (h: number) => number, hs = [2, Math.SQRT2, 1]) => hs.map((h) => ({ h, value: f(h) }));

describe('convergenceBand', () => {
  it('recovers the order and the limit of q = q* + C·h^p', () => {
    for (const p of [1, 1.5, 2]) {
      const b = convergenceBand(lv((h) => 10 + 3 * h ** p), 2);
      expect(b.kind).toBe('converging');
      expect(b.order!).toBeCloseTo(p, 6);
      expect(b.extrapolated!).toBeCloseTo(10, 6);
      expect(b.lo).toBeCloseTo(10, 6);
      expect(b.hi).toBeCloseTo(13, 6);
    }
  });

  it('also with unequal steps between the levels', () => {
    expect(observedOrder(3, 1.7, 1, (1 ** 1.3 - 1.7 ** 1.3) / (1.7 ** 1.3 - 3 ** 1.3))).toBeCloseTo(1.3, 6);
    const b = convergenceBand(lv((h) => 5 - h ** 1.3, [3, 1.7, 1]), 2);
    expect(b.extrapolated!).toBeCloseTo(5, 6);
  });

  it('caps the order used for the extrapolation (a high observed order is mostly noise)', () => {
    const b = convergenceBand(lv((h) => 10 + 0.5 * h ** 4), 2);
    expect(b.order!).toBeCloseTo(4, 6);
    // with p = 2 instead of 4 the correction is larger (conservative)
    expect(b.extrapolated!).toBeLessThan(10);
  });

  it('flags a value that keeps growing under refinement (singular corner)', () => {
    const b = convergenceBand(lv((h) => 10 * h ** -0.45), 2);
    expect(b.kind).toBe('diverging');
    expect(b.hi).toBe(Infinity);
    expect(b.extrapolated).toBeNull();
  });

  it('agreement within the grid scatter counts as converged', () => {
    expect(convergenceBand(lv(() => 10), 2).kind).toBe('converged');
    const b = convergenceBand([{ h: 2, value: 10.2 }, { h: 1.4, value: 9.9 }, { h: 1, value: 10.1 }], 2);
    expect(b.kind).toBe('converged');
    expect(b.lo).toBeCloseTo(9.9);
    expect(b.hi).toBeCloseTo(10.2);
  });

  it('scatter without a trend gives the spread of the levels, no extrapolation', () => {
    const b = convergenceBand([{ h: 2, value: 28 }, { h: 1.4, value: 34 }, { h: 1, value: 30 }], 2);
    expect(b.kind).toBe('oscillating');
    expect([b.lo, b.hi]).toEqual([28, 34]);
  });

  it('slow growth within the scatter is not called a singularity', () => {
    const b = convergenceBand([{ h: 2, value: 10 }, { h: 1.4, value: 10.4 }, { h: 1, value: 10.8 }], 2);
    expect(b.kind).toBe('oscillating');
    expect([b.lo, b.hi]).toEqual([10, 10.8]);
  });

  it('the main level may be the middle one', () => {
    const b = convergenceBand(lv((h) => 10 + 3 * h), 1);
    expect(b.hi).toBeCloseTo(10 + 3 * Math.SQRT2, 6);
    expect(b.lo).toBeCloseTo(10, 6);
  });
});

it('extra levels: coarse results get one finer and one coarser level, fine results two coarser', () => {
  expect(bandLevels(1, 25_000)).toEqual([Math.SQRT2, 1 / Math.SQRT2]);
  expect(bandLevels(1, 200_000)).toEqual([Math.SQRT2, 2]);
});

it('real case: the sharp inner corner of the example bracket is recognised as singular', () => {
  const m = fromSoup(exampleBracket());
  // von Mises (r = 1): the inner corner is on the compression side, which a pressure-dependent criterion discounts
  const vm = { ...DEFAULT_MATERIALS[0], compression: 1 };
  const tip = facesWithNormal(m, 0, 1).filter((t) => m.positions[m.indices[t * 3] * 3] > 59);
  const levels = [1.13, 0.8, 0.57].map((h) => {
    const r = runAnalysis({ mesh: m, material: vm, voxelSize: h, selfWeight: false, fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: tip, kg: 5 }] });
    // the peak sits at the inner corner (x = 6, z = 34)
    expect(Math.hypot(r.weakPoint![0] - 6, r.weakPoint![2] - 34)).toBeLessThan(3);
    return { h, value: r.maxStress };
  });
  expect(convergenceBand(levels, 1).kind).toBe('diverging');
});
