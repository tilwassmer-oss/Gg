/** Local refinement around the weak point as a submodel (review D2.1). */
import { describe, expect, it } from 'vitest';
import { runAnalysis, type AnalysisInput } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { selectTriangles } from '../src/core/mesh';
import { evaluateScenario, scaleResult } from '../src/core/whatif';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { boxWithChamferedHoleY } from './helpers';

const mat = DEFAULT_MATERIALS[0];
// plate 100 × 5 × 40 with a hole r = 5 in the middle, pulled along x
const plate = boxWithChamferedHoleY(100, 5, 40, 50, 20, 5, 0, 0, 64);
const input = (extra: Partial<AnalysisInput>): AnalysisInput => ({
  mesh: plate, material: mat, targetVoxels: 4000, selfWeight: true,
  fixed: selectTriangles(plate, (x, _y, _z, n) => n[0] < -0.99 && x < 1e-6),
  loads: [{ triangles: selectTriangles(plate, (x, _y, _z, n) => n[0] > 0.99 && x > 100 - 1e-6), kg: 200, dir: [1, 0, 0] }],
  ...extra,
});

describe('submodel refinement', () => {
  const coarse = runAnalysis(input({}));
  const refined = runAnalysis(input({ refine: true }));
  const fine = runAnalysis(input({ voxelSize: coarse.voxelSize / 3 }));

  it('reproduces the notch stress of a model that is fine everywhere', () => {
    const info = refined.data.base.refine!;
    expect('skipped' in info).toBe(false);
    expect(refined.data.refine!.h).toBeCloseTo(coarse.voxelSize / 3, 6);
    // the coarse model misses a fifth of the peak at the hole; the submodel lands within a few per cent
    expect(Math.abs(refined.maxStress / fine.maxStress - 1)).toBeLessThan(0.08);
    expect(Math.abs(refined.maxStress - fine.maxStress)).toBeLessThan(0.5 * Math.abs(coarse.maxStress - fine.maxStress));
    // weak point at the flank of the hole (90° to the load)
    const wp = refined.weakPoint!;
    expect(Math.hypot(wp[0] - 50, wp[2] - 20)).toBeLessThan(5.6);
    expect(Math.abs(wp[0] - 50)).toBeLessThan(2);
    // global stiffness does not change
    expect(refined.maxDisplacement).toBeCloseTo(coarse.maxDisplacement, 6);
  });

  it('what-if and load scaling use the refined nodes', () => {
    const sc = { material: mat, limits: DEFAULT_LIMITS, caseIndex: 0 as const };
    const one = evaluateScenario(refined.data, sc);
    const two = evaluateScenario(refined.data, { ...sc, factor: 2 });
    expect(two.maxStress).toBeGreaterThan(1.9 * one.maxStress);
    const scaled = evaluateScenario(scaleResult(refined.data, [2]), sc);
    expect(scaled.maxStress).toBeCloseTo(two.maxStress, 3);
    expect(one.maxStress).toBeCloseTo(refined.maxStress, 4);
  });

  it('the display surface at the hole carries the submodel values', () => {
    const d = refined.data, c = coarse.data;
    let maxR = 0, maxC = 0;
    const vm = (s: Float32Array, i: number) => {
      const [a, b, e, xy, yz, zx] = Array.from(s.subarray(i * 6, i * 6 + 6));
      return Math.sqrt(0.5 * ((a - b) ** 2 + (b - e) ** 2 + (e - a) ** 2) + 3 * (xy * xy + yz * yz + zx * zx));
    };
    for (let i = 0; i < d.display.positions.length / 3; i++) maxR = Math.max(maxR, vm(d.display.cases[0].sL, i));
    for (let i = 0; i < c.display.positions.length / 3; i++) maxC = Math.max(maxC, vm(c.display.cases[0].sL, i));
    expect(maxR).toBeGreaterThan(1.1 * maxC);
    // the colours reach the reported peak (the colour scale ends there)
    expect(maxR).toBeGreaterThan(0.95 * refined.maxStress);
  });

  it('a printed part keeps its sparse inside at the cut faces of the box', () => {
    const print = { wall: 1.2, infill: 0.2 };
    const c = runAnalysis(input({ print }));
    const r = runAnalysis(input({ print, refine: true }));
    const f = runAnalysis(input({ print, voxelSize: c.voxelSize / 3 }));
    expect('skipped' in r.data.base.refine!).toBe(false);
    // without the margin the cut faces became solid walls and the box carried far too much
    expect(Math.abs(r.maxStress / f.maxStress - 1)).toBeLessThan(0.1);
  });

  it('is skipped when a support or load lies in the box', () => {
    // short plate: the clamp and the loaded face are within a few voxels of the hole
    const short = boxWithChamferedHoleY(10, 5, 40, 5, 20, 3, 0, 0, 32);
    const r = runAnalysis({
      mesh: short, material: mat, targetVoxels: 4000, selfWeight: false, refine: true,
      fixed: selectTriangles(short, (x, _y, _z, n) => n[0] < -0.99 && x < 1e-6),
      loads: [{ triangles: selectTriangles(short, (x, _y, _z, n) => n[0] > 0.99 && x > 10 - 1e-6), kg: 50, dir: [1, 0, 0] }],
    });
    expect(r.data.base.refine).toEqual({ skipped: 'blocked' });
    expect(r.data.refine).toBeUndefined();
  });
});
