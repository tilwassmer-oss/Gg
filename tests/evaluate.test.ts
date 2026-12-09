import { describe, expect, it } from 'vitest';
import { rate } from '../src/core/evaluate';

describe('evaluation', () => {
  it('traffic light thresholds', () => {
    expect(rate(2.5)).toBe('green');
    expect(rate(2)).toBe('green');
    expect(rate(1.5)).toBe('yellow');
    expect(rate(1.1)).toBe('red');
    expect(rate(1.5, { green: 1.4, yellow: 1 })).toBe('green');
  });
});
