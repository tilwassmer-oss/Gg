/** Hole selection at chamfered / countersunk holes and rejection of pins without a hole (review B1). */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { checkMesh, floodSelectHole, selectTriangles, triangleAdjacency } from '../src/core/mesh';
import { boxWithChamferedHoleY } from './helpers';

const mat = DEFAULT_MATERIALS[0];

describe('hole selection at chamfers and countersinks', () => {
  // plate 40 × 10 × 20, hole r = 4 along y at (20, 10), 45° chamfer 1.5 mm
  const cases: [string, number, number][] = [['countersink (top)', 1.5, 0], ['chamfer both sides', 1.5, 1.5]];
  for (const [name, cTop, cBot] of cases) {
    for (const seg of [8, 24, 48]) {
      it(`${name}, ${seg} segments: whole cylindrical wall from every start triangle, axis along y`, () => {
        const m = boxWithChamferedHoleY(40, 10, 20, 20, 10, 4, cTop, cBot, seg);
        expect(checkMesh(m).boundaryEdges).toBe(0);
        const adj = triangleAdjacency(m);
        const wall = selectTriangles(m, (x, _y, z, n) => Math.hypot(x - 20, z - 10) < 4.05 && Math.abs(n[1]) < 0.1);
        expect(wall.length).toBe(2 * seg);
        for (const seed of wall) {
          const { triangles, axis } = floodSelectHole(m, adj, seed);
          expect(new Set(triangles)).toEqual(new Set(wall));
          expect(Math.abs(axis![1])).toBeGreaterThan(0.999);
        }
      });
    }
  }

  it('a flat face next to a chamfer stays a flat face without an axis', () => {
    const m = boxWithChamferedHoleY(40, 10, 20, 20, 10, 4, 1.5, 1.5, 24);
    const top = selectTriangles(m, (_x, y, _z, n) => n[1] > 0.99 && y > 9.99);
    const adj = triangleAdjacency(m);
    for (const seed of top.slice(0, 20)) {
      const r = floodSelectHole(m, adj, seed);
      expect(new Set(r.triangles)).toEqual(new Set(top));
      expect(r.axis).toBeNull();
    }
  });
});

describe('pin support needs a hole', () => {
  it('a pin on a flat face is rejected with an error instead of a result', () => {
    const m = boxWithChamferedHoleY(60, 5, 20, 50, 10, 4, 0, 0, 24);
    expect(() => runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: false,
      fixed: selectTriangles(m, (x, _y, _z, n) => n[0] < -0.99 && x < 1e-6),
      supports: [{ type: 'pin', triangles: selectTriangles(m, (x, _y, _z, n) => n[0] > 0.99 && x > 60 - 1e-6) }],
      loads: [{ triangles: selectTriangles(m, (x, _y, z, n) => n[2] > 0.99 && Math.abs(x - 30) < 3 && z > 19), kg: 1 }],
    })).toThrow(/pinNoHole/);
  });
});
