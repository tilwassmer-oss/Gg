/** Assemblies with a material per body (review D2.4). */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS, type Material } from '../src/core/materials';
import { boxMesh, mergeMeshes } from '../src/core/mesh';
import { evaluateScenario } from '../src/core/whatif';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { facesWithNormal } from './helpers';

const pla = DEFAULT_MATERIALS[0];
const stiff: Material = { ...pla, id: 'x10', name: 'x10', E: pla.E * 10, density: pla.density * 3 };
// cantilever 100 × 10 × 10, two bodies meeting at x = 50
const inner = boxMesh([0, 0, 0], [50, 10, 10]);
const outer = boxMesh([50, 0, 0], [100, 10, 10]);
const bar = mergeMeshes([inner, outer]);
const tip = facesWithNormal(bar, 0, 1);
const run = (parts?: { name: string; mesh: typeof outer; material: Material }[], material = pla) =>
  runAnalysis({
    mesh: bar, material, targetVoxels: 8000, selfWeight: false, fixed: facesWithNormal(bar, 0, -1),
    loads: [{ triangles: tip, kg: 1 }], parts,
  });

describe('material per body', () => {
  const single = run();
  const multi = run([{ name: 'outer', mesh: outer, material: stiff }]);

  it('a body with the main material changes nothing', () => {
    const same = run([{ name: 'outer', mesh: outer, material: pla }]);
    expect(same.maxDisplacement).toBeCloseTo(single.maxDisplacement, 6);
    expect(same.maxStress).toBeCloseTo(single.maxStress, 4);
  });

  it('a stiffer outer half lowers the tip deflection as beam theory predicts', () => {
    // δ = P ∫ (L − x)² / EI dx: inner half (L³ − (L/2)³)/3, outer half (L/2)³/3 divided by 10
    const ratio = (1e6 - 1.25e5 + 1.25e5 / 10) / 1e6;
    expect(multi.maxDisplacement / single.maxDisplacement).toBeCloseTo(ratio, 1);
    expect(Math.abs(multi.maxDisplacement / single.maxDisplacement - ratio)).toBeLessThan(0.03);
    // statically determinate: the bending stress at the clamp does not depend on the stiffness
    expect(multi.maxStress).toBeCloseTo(single.maxStress, 0);
  });

  it('nodes are evaluated with their own allowable stress and the mass adds up', () => {
    const weak: Material = { ...stiff, strength: 0.5 };
    const r = run([{ name: 'outer', mesh: outer, material: weak }]);
    // the weak outer half governs, although its stresses are lower than at the clamp
    expect(r.weakPoint![0]).toBeGreaterThan(48);
    const ev = evaluateScenario(r.data, { material: pla, limits: DEFAULT_LIMITS, caseIndex: 0 });
    expect(ev.massG).toBeCloseTo((pla.density * 5000 + weak.density * 5000) / 1000, 1);
    expect(r.data.nodes.part!.some((p) => p === 1)).toBe(true);
    expect(r.data.display.part!.some((p) => p === 1)).toBe(true);
  });

  it('different Poisson ratios are flagged', () => {
    const r = run([{ name: 'outer', mesh: outer, material: { ...stiff, nu: 0.45 } }]);
    expect(r.warnings).toContain('nuMixed');
    // small differences (PLA 0.35 / steel 0.30) are not worth a warning
    expect(multi.warnings).not.toContain('nuMixed');
  });

  it('the touching faces inside the assembly are no unmapped surface', () => {
    expect(multi.warnings).not.toContain('unmapped');
  });
});
