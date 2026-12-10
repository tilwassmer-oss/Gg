/** Evaluation exclusion only at the rim of a clamp (review B3). */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { boxMesh } from '../src/core/mesh';
import { facesWithNormal } from './helpers';

describe('clamp exclusion zone', () => {
  it('a block clamped over its whole base: nodes in the middle of the clamped face are evaluated, the rim is not', () => {
    const m = boxMesh([0, 0, 0], [40, 40, 20]);
    const r = runAnalysis({
      mesh: m, material: DEFAULT_MATERIALS[0], mode: 'fast', selfWeight: false,
      fixed: facesWithNormal(m, 2, -1),
      loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 5, dir: [0, 1, 0] }],
    });
    const { coords } = r.fe;
    const cand = r.data.nodes.candidate;
    let zMin = Infinity;
    for (let n = 0; n < coords.length / 3; n++) zMin = Math.min(zMin, coords[n * 3 + 2]);
    let mid = 0, midCand = 0, rim = 0, rimCand = 0;
    for (let n = 0; n < coords.length / 3; n++) {
      if (Math.abs(coords[n * 3 + 2] - zMin) > 1e-6) continue;
      const x = coords[n * 3], y = coords[n * 3 + 1];
      // middle: farther than 10 mm from the rim of the clamped face, i.e. well over 2 voxels of the fast grid
      if (Math.min(x, 40 - x, y, 40 - y) > 10) { mid++; if (cand[n]) midCand++; }
      if (Math.min(x, 40 - x, y, 40 - y) < 0.5) { rim++; if (cand[n]) rimCand++; }
    }
    expect(mid).toBeGreaterThan(0);
    expect(midCand).toBe(mid);
    expect(rim).toBeGreaterThan(0);
    expect(rimCand).toBe(0);
  });
});
