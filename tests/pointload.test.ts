/** Point loads: no stiffness value, displacement without the singular indentation (review B5). */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { DEFAULT_MATERIALS, G_N_PER_KG } from '../src/core/materials';
import { evaluateScenario } from '../src/core/whatif';
import { boxMesh } from '../src/core/mesh';
import { beam, facesWithNormal, relErr } from './helpers';

const mat = DEFAULT_MATERIALS[0];
const m = beam(100, 10, 10);
const run = (mode: 'fast' | 'accurate', radius: number) => runAnalysis({
  mesh: m, material: mat, mode, selfWeight: false, fixed: facesWithNormal(m, 0, -1),
  loads: [{ triangles: facesWithNormal(m, 2, 1), kg: 1, dir: [0, 0, -1], center: [95, 5, 10], radius }],
});
const sc = { material: mat, limits: DEFAULT_LIMITS };

describe('point load', () => {
  it('gives no stiffness value; a circle load larger than a voxel does', () => {
    expect(evaluateScenario(run('fast', 0).data, sc).stiffness).toBeNull();
    expect(evaluateScenario(run('fast', 3).data, sc).stiffness).not.toBeNull();
  });

  it('a compact block under a point load: max displacement no longer doubles with every refinement', () => {
    // the indentation under a point force is singular (u ~ 1/r): taken at the node itself, fast → accurate gave
    // 2.07× (and the stiffness halved). Without the excluded zone (fixed size in mm) the ratio is 1.29; the rest
    // comes from the cubic shape of that zone. Bound 1.5 separates the two.
    const b = boxMesh([0, 0, 0], [20, 20, 10]);
    const d = (mode: 'fast' | 'accurate') => evaluateScenario(runAnalysis({
      mesh: b, material: mat, mode, selfWeight: false, fixed: facesWithNormal(b, 2, -1),
      loads: [{ triangles: facesWithNormal(b, 2, 1), kg: 1, dir: [0, 0, -1], center: [10, 10, 10], radius: 0 }],
    }).data, sc).maxDisplacement;
    const ratio = d('accurate') / d('fast');
    console.log(`block point load: accurate / fast = ${ratio.toFixed(3)}`);
    expect(ratio).toBeLessThan(1.5);
  });

  it('max displacement is mesh independent (within 3 %) and matches beam theory at x = 95 within 5 %', () => {
    const a = evaluateScenario(run('fast', 0).data, sc).maxDisplacement;
    const b = evaluateScenario(run('accurate', 0).data, sc).maxDisplacement;
    // Timoshenko, load at a = 95, tip deflection: F a²(3L − a)/(6EI) + F a/(κGA)
    const F = G_N_PER_KG, E = mat.E, G = E / (2 * (1 + mat.nu)), I = 1e4 / 12, A = 100, L = 100, x = 95;
    const ref = (F * x * x * (3 * L - x)) / (6 * E * I) + (F * x) / ((5 / 6) * G * A);
    console.log(`point load: fast ${a.toFixed(5)} accurate ${b.toFixed(5)} ref ${ref.toFixed(5)}`);
    expect(relErr(b, a)).toBeLessThan(0.03);
    expect(relErr(b, ref)).toBeLessThan(0.05);
  });
});
