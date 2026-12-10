/** Colour fields of the result view (review D3.2). */
import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { BASIC_FIELDS, colorize, deformScale, fieldValue, FIXED_RANGE, localSafety, UTIL_STOPS, type FieldContext } from '../src/app/resultView';
import { initialView } from '../src/app/ResultScreen';

const ctx: FieldContext = { E: 3500, nu: 0.35, allowable: 20, layerAllowable: 12, printDir: [0, 0, 1] };
const uniaxial = (sx: number, sz = 0) => Float64Array.from([sx, 0, sz, 0, 0, 0]);
const u0 = new Float64Array(3);

describe('utilisation field', () => {
  it('is stress / allowable in %, the larger of von Mises and the layer criterion (= 1 / local safety)', () => {
    expect(fieldValue('util', uniaxial(10), u0, ctx)).toBeCloseTo(50, 6);
    // 6 MPa across the layers: layer 6/12 = 50 % > von Mises 6/20 = 30 %
    expect(fieldValue('util', uniaxial(0, 6), u0, ctx)).toBeCloseTo(50, 6);
    const s = uniaxial(7, 3);
    expect(fieldValue('util', s, u0, ctx)).toBeCloseTo(100 / localSafety(s, ctx), 6);
  });

  it('has a fixed scale 0 … 100 %; red only at or above 100 %', () => {
    expect(FIXED_RANGE.util).toEqual([0, 100]);
    const sc = { field: 'util' as const, min: 0, max: 100, limits: DEFAULT_LIMITS };
    const red = UTIL_STOPS[UTIL_STOPS.length - 1][1];
    const c = new Float32Array(3);
    const isRed = () => Math.abs(c[0] - red[0]) < 0.02 && Math.abs(c[1] - red[1]) < 0.02 && Math.abs(c[2] - red[2]) < 0.02;
    colorize(sc, 100, c, 0); expect(isRed()).toBe(true);
    colorize(sc, 250, c, 0); expect(isRed()).toBe(true);
    colorize(sc, 90, c, 0); expect(isRed()).toBe(false);
    colorize(sc, 5, c, 0); expect(c[2]).toBeGreaterThan(c[0]); // blue end
  });

  it('stress is the default view in both modes, utilisation is the second view', () => {
    expect(BASIC_FIELDS.slice(0, 2)).toEqual(['vm', 'util']);
    // stress by default in both modes; supports and loads hidden
    expect(initialView().field).toBe('vm');
    expect(initialView().showBC).toBe(false);
  });
});

describe('deformation exaggeration (D3.3)', () => {
  it('rounds the factor to 1 / 2 / 5 × 10ⁿ, never below 1, 1:1 on request, 0 when off', () => {
    // 100 mm part, 0.04 mm displacement: raw 200 → 200
    expect(deformScale(100, 0.04, true, false)).toBe(200);
    // raw 8 / 0.83 ≈ 9.6 → 5
    expect(deformScale(100, 0.83, true, false)).toBe(5);
    // raw 8 / 0.03 ≈ 267 → 200
    expect(deformScale(100, 0.03, true, false)).toBe(200);
    expect(deformScale(100, 20, true, false)).toBe(1);
    expect(deformScale(100, 0.04, true, true)).toBe(1);
    expect(deformScale(100, 0.04, false, false)).toBe(0);
  });
});

describe('auto colour range (review D3.4)', () => {
  it('ends at the reported maxima: excluded spots (point-load indentation) set neither stress nor displacement range', async () => {
    const { runAnalysis } = await import('../src/core/analysis');
    const { DEFAULT_MATERIALS } = await import('../src/core/materials');
    const { boxMesh } = await import('../src/core/mesh');
    const { evaluateScenario, factors } = await import('../src/core/whatif');
    const { autoRange } = await import('../src/app/resultView');
    const { facesWithNormal } = await import('./helpers');
    const mat = DEFAULT_MATERIALS[0];
    const b = boxMesh([0, 0, 0], [20, 20, 10]);
    const d = runAnalysis({
      mesh: b, material: mat, mode: 'fast', selfWeight: false, fixed: facesWithNormal(b, 2, -1),
      loads: [{ triangles: facesWithNormal(b, 2, 1), kg: 1, dir: [0, 0, -1], center: [10, 10, 10], radius: 0 }],
    }).data;
    const ev = evaluateScenario(d, { material: mat, limits: DEFAULT_LIMITS });
    const f = factors(d, { material: mat, caseIndex: 0 });
    // same nodes, same arithmetic → equal up to rounding
    expect(autoRange(d, 0, 'disp', f, ctx)[1]).toBeCloseTo(ev.maxDisplacement, 9);
    expect(autoRange(d, 0, 'vm', f, ctx)[1]).toBeCloseTo(ev.maxStress, 9);
  });
});
