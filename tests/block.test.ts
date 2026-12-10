/** Block PCG for several load cases at once (review D1.4). */
import { expect, it } from 'vitest';
import { runAnalysis, type AnalysisInput } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { exampleBracket } from '../src/app/examples';
import { fromSoup } from '../src/core/mesh';
import { facesWithNormal } from './helpers';

const m = fromSoup(exampleBracket());
const tip = facesWithNormal(m, 0, 1).filter((t) => m.positions[m.indices[t * 3] * 3] > 59);
const top = facesWithNormal(m, 2, 1);
const base = { mesh: m, material: DEFAULT_MATERIALS[0], targetVoxels: 6000, fixed: facesWithNormal(m, 0, -1) };

function compare(inp: AnalysisInput) {
  const a = runAnalysis(inp, () => {}, { block: false });
  const b = runAnalysis(inp);
  expect(b.warnings).not.toContain('notConverged');
  expect(b.maxStress).toBeCloseTo(a.maxStress, 5);
  expect(b.maxDisplacement).toBeCloseTo(a.maxDisplacement, 7);
  expect(b.data.base.cases.length).toBe(a.data.base.cases.length);
  return { a, b };
}

it('block solve gives the same result as separate solves (two cases + self weight)', () => {
  const { a, b } = compare({
    ...base, selfWeight: true, caseNames: ['1', '2'],
    loads: [{ triangles: tip, kg: 5, case: 0 }, { triangles: top, kg: 3, case: 1, dir: [0, 1, 0] }],
  });
  // shared search space: fewer iterations per right-hand side
  expect(b.iterations).toBeLessThan(a.iterations);
});

it('linearly dependent load cases fall back to single solves and stay correct', () => {
  compare({
    ...base, selfWeight: false, caseNames: ['1', '2'],
    loads: [{ triangles: tip, kg: 5, case: 0 }, { triangles: tip, kg: 10, case: 1 }],
  });
});

it('an empty load case is skipped', () => {
  compare({ ...base, selfWeight: true, caseNames: ['1', '2'], loads: [{ triangles: tip, kg: 5, case: 1 }] });
});
