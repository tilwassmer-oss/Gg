import { describe, expect, it } from 'vitest';
import { failureLoadFactor, rate } from '../src/core/evaluate';
import { vonMises } from '../src/core/hex8';

describe('evaluation', () => {
  it('traffic light thresholds', () => {
    expect(rate(2.5)).toBe('green');
    expect(rate(2)).toBe('green');
    expect(rate(1.5)).toBe('yellow');
    expect(rate(1.1)).toBe('red');
    expect(rate(1.5, { green: 1.4, yellow: 1 })).toBe('green');
  });

  it('failure load factor with superposed self weight', () => {
    const sG = new Float64Array([2, 0, 0, 0, 0, 0]);
    const sL = new Float64Array([3, 0, 0, 1, 0, 0]);
    const cand = new Uint8Array([1]);
    const { lambda } = failureLoadFactor(sG, sL, 20, cand);
    const s = Array.from(sG).map((v, i) => v + lambda * sL[i]);
    expect(vonMises(s)).toBeCloseTo(20, 9);
    // without self weight: linear
    expect(failureLoadFactor(null, sL, 20, cand).lambda).toBeCloseTo(20 / vonMises(sL), 9);
    // self weight alone too high
    expect(failureLoadFactor(new Float64Array([30, 0, 0, 0, 0, 0]), sL, 20, cand).lambda).toBe(0);
  });
});
