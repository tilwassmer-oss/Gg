/** Mesh convergence: results must stabilise under refinement. */
import { expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { beam, facesWithNormal, meanOver, relErr } from './helpers';

it('cantilever converges under voxel refinement', () => {
  const L = 100, b = 10, H = 10;
  const m = beam(L, b, H);
  const rows: { h: number; tip: number; mid: number; max: number }[] = [];
  for (const h of [2.5, 1.25, 0.625]) {
    const r = runAnalysis({
      mesh: m, material: DEFAULT_MATERIALS[0], voxelSize: h, selfWeight: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 1 }],
    });
    rows.push({
      h,
      tip: meanOver(r.fe, r.fe.u, 3, 2, (x) => Math.abs(x - L) < 1e-6),
      mid: meanOver(r.fe, r.fe.stress, 6, 0, (x, _y, z) => Math.abs(x - L / 2) < 1e-6 && Math.abs(z - H) < 1e-6),
      max: r.maxStress,
    });
  }
  console.table(rows);
  const [, b2, c] = rows;
  expect(relErr(b2.tip, c.tip)).toBeLessThan(0.02);
  expect(relErr(b2.mid, c.mid)).toBeLessThan(0.02);
  expect(relErr(b2.max, c.max)).toBeLessThan(0.05);
  // monotone convergence of the deflection (stiffness decreases with refinement)
  expect(Math.abs(rows[2].tip)).toBeGreaterThanOrEqual(Math.abs(rows[1].tip) * 0.999);
});
