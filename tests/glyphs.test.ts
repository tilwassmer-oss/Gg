/** Support symbols and grey excluded zones (review D5.1). */
import { describe, expect, it } from 'vitest';
import { nodeLookup, displayExcluded } from '../src/app/resultView';
import { supportGlyph } from '../src/app/glyphs';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { boxMesh } from '../src/core/mesh';
import { beam, boxWithHoleY, facesWithNormal, holeTriangles } from './helpers';

describe('support symbols', () => {
  it('fixed / sliding: at the face centre, pointing outwards, sized after the face', () => {
    const m = boxMesh([0, 0, 0], [40, 20, 10]);
    const g = supportGlyph(m, { type: 'slide', triangles: facesWithNormal(m, 2, -1) }, 45);
    expect(g.type).toBe('slide');
    expect(g.origin.map((v) => +v.toFixed(6))).toEqual([20, 10, 0]);
    expect(g.dir[2]).toBeCloseTo(-1, 9);
    expect(g.extent).toBeGreaterThanOrEqual(45 * 0.04);
    expect(g.extent).toBeLessThanOrEqual(45 * 0.12);
  });

  it('pin: axis line along the fitted hole axis through the middle of the wall', () => {
    const m = boxWithHoleY(60, 6, 20, 45, 10, 4, 32);
    const g = supportGlyph(m, { type: 'pin', triangles: holeTriangles(m, 45, 10, 4) }, 60);
    expect(g.type).toBe('pin');
    expect(Math.abs(g.dir[1])).toBeGreaterThan(0.999);
    expect(g.origin[0]).toBeCloseTo(45, 1);
    expect(g.origin[1]).toBeCloseTo(3, 1);
    expect(g.origin[2]).toBeCloseTo(10, 1);
    expect(g.extent).toBeCloseTo(3, 1);
  });
});

describe('excluded zones', () => {
  it('display vertices at the clamp rim are marked, the free span is not', () => {
    const m = beam(100, 10, 10);
    const r = runAnalysis({
      mesh: m, material: DEFAULT_MATERIALS[0], mode: 'fast', selfWeight: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 1, dir: [0, 0, -1] }],
    });
    const ex = displayExcluded(r.data, nodeLookup(r.data));
    const p = r.data.display.positions;
    let rim = 0, rimEx = 0, mid = 0, midEx = 0;
    for (let v = 0; v < p.length / 3; v++) {
      const x = p[v * 3], z = p[v * 3 + 2];
      if (x < 0.2 && z > 9.8) { rim++; if (ex[v]) rimEx++; }
      if (Math.abs(x - 50) < 5) { mid++; if (ex[v]) midEx++; }
    }
    expect(rim).toBeGreaterThan(0);
    expect(rimEx).toBe(rim);
    expect(mid).toBeGreaterThan(0);
    expect(midEx).toBe(0);
  });
});
