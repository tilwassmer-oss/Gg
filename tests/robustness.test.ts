import { describe, expect, it } from 'vitest';
import { AnalysisError, runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { boxMesh, fromSoup, type TriMesh } from '../src/core/mesh';
import { beam, facesWithNormal } from './helpers';

const mat = DEFAULT_MATERIALS.find((x) => x.id === 'petg')!;

function merge(a: TriMesh, b: TriMesh): TriMesh {
  const soup: number[] = [];
  for (const m of [a, b]) for (const i of m.indices) soup.push(m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]);
  return fromSoup(soup);
}

describe('robustness', () => {
  it('rejects a model without support', () => {
    const m = beam(50, 10, 10);
    expect(() => runAnalysis({ mesh: m, material: mat, fixed: [], loads: [{ triangles: [0], kg: 1 }], selfWeight: true }))
      .toThrowError(AnalysisError);
  });

  it('rejects a model without any load', () => {
    const m = beam(50, 10, 10);
    expect(() => runAnalysis({ mesh: m, material: mat, fixed: facesWithNormal(m, 0, -1), loads: [], selfWeight: false }))
      .toThrowError(/noLoad/);
  });

  it('ignores bodies that are not connected to the support', () => {
    const m = merge(beam(50, 10, 10), boxMesh([70, 0, 0], [80, 10, 10]));
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: true,
      fixed: facesWithNormal(m, 0, -1).filter((t) => m.positions[m.indices[t * 3] * 3] < 1), loads: [],
    });
    expect(r.warnings).toContain('floatingRemoved');
    expect(Number.isFinite(r.maxStress)).toBe(true);
    expect(r.warnings).not.toContain('notConverged');
  });

  it('self weight only: no "holds" value, safety factor from own weight', () => {
    const m = beam(50, 10, 10);
    const r = runAnalysis({ mesh: m, material: mat, mode: 'fast', selfWeight: true, fixed: facesWithNormal(m, 0, -1), loads: [] });
    expect(r.holdsKg).toBeNull();
    expect(r.safetyFactor).toBeGreaterThan(100);
    expect(r.rating).toBe('green');
  });

  it('huge load gives red rating and consistent failure load', () => {
    const m = beam(100, 10, 10);
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: true,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 50 }],
    });
    expect(r.rating).toBe('red');
    expect(r.holdsKg!).toBeLessThan(50);
    expect(r.holdsKg!).toBeCloseTo(50 * r.safetyFactor, 0);
  });
});
