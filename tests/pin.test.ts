/** Pin support: radial at the whole wall, axial only on a ring (review B4). */
import { describe, expect, it } from 'vitest';
import { runAnalysis, type AnalysisResult } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { selectTriangles } from '../src/core/mesh';
import { vonMises6 } from '../src/core/tensor';
import { boxWithHoleY, holeTriangles } from './helpers';

const mat = DEFAULT_MATERIALS[0];

/** largest evaluated von Mises within `band` mm of the hole wall */
function holePeak(r: AnalysisResult, cx: number, cz: number, rad: number, band: number): number {
  const { coords, stress, candidate } = r.fe;
  let mx = 0;
  for (let n = 0; n < coords.length / 3; n++) {
    if (!candidate[n]) continue;
    const d = Math.hypot(coords[n * 3] - cx, coords[n * 3 + 2] - cz);
    if (d < rad + band) mx = Math.max(mx, vonMises6(stress, n * 6));
  }
  return mx;
}

describe('pin support', () => {
  // plate 60 × 5 × 20 clamped at x = 0, pin in a Ø8 hole at x = 50, load on the top between them
  const m = boxWithHoleY(60, 5, 20, 50, 10, 4, 64);
  const run = (mode: 'fast' | 'accurate') => runAnalysis({
    mesh: m, material: mat, mode, selfWeight: false,
    fixed: selectTriangles(m, (x, _y, _z, n) => n[0] < -0.99 && x < 1e-6),
    supports: [{ type: 'pin', triangles: holeTriangles(m, 50, 10, 4) }],
    loads: [{ triangles: selectTriangles(m, (x, _y, z, n) => n[2] > 0.99 && Math.abs(x - 30) < 3 && z > 19), kg: 5 }],
  });

  // review asks for < 15 %; 10 % is used because it separates the two models: with the wall clamped axially
  // the peak grew by 11 % from fast to accurate (edge singularity), with the axial ring by 6.5 %
  it('the peak at the hole wall changes by less than 10 % between fast and accurate (no edge singularity)', () => {
    const fast = holePeak(run('fast'), 50, 10, 4, 1.5);
    const acc = holePeak(run('accurate'), 50, 10, 4, 1.5);
    console.log(`pin hole peak: fast ${fast.toFixed(3)} accurate ${acc.toFixed(3)} (${(100 * (acc / fast - 1)).toFixed(1)} %)`);
    expect(Math.abs(acc / fast - 1)).toBeLessThan(0.1);
  });

  it('a pin alone does not hold a part (rotation about the pin stays free)', () => {
    expect(() => runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: false,
      supports: [{ type: 'pin', triangles: holeTriangles(m, 50, 10, 4) }],
      loads: [{ triangles: selectTriangles(m, (x, _y, z, n) => n[2] > 0.99 && Math.abs(x - 30) < 3 && z > 19), kg: 5 }],
    })).toThrow(/underconstrained/);
  });
});
