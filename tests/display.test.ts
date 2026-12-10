/** Display values (colours, probes) on the surface: only surface nodes facing the same way are used (review D3.1). */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS, G_N_PER_KG } from '../src/core/materials';
import { boxMesh } from '../src/core/mesh';
import { vonMises6 } from '../src/core/tensor';
import { beam, facesWithNormal, relErr } from './helpers';

const mat = DEFAULT_MATERIALS[0];

function plate(t: number) {
  const m = boxMesh([0, 0, 0], [40, 10, t]);
  const kg = 0.02 * t * t;
  const r = runAnalysis({
    mesh: m, material: mat, voxelSize: 1, selfWeight: false,
    fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg }],
  });
  return { r, kg, sL: r.data.display.cases[0].sL };
}

/** display vertices on the top face, away from the clamp, the load and the long edges */
function forTop(p: ReturnType<typeof plate>, t: number, f: (v: number, x: number) => void) {
  const pos = p.r.data.display.positions;
  for (let v = 0; v < pos.length / 3; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (z < t - 1e-6 || x < 5 || x > 35 || y < 1 || y > 9) continue;
    f(v, x);
  }
}

describe('surface display values', () => {
  // t = 1: wall on the grid; t = 1.4: two partly filled voxels, the surface between the node layers
  for (const t of [1, 1.4])
    it(`plate t = ${t} mm with 1 mm voxels under bending: top-surface colours within 10 % of beam theory`, () => {
      const r = plate(t);
      const F = r.kg * G_N_PER_KG;
      let n = 0, worst = 0;
      forTop(r, t, (v, x) => {
        worst = Math.max(worst, relErr(r.sL[v * 6], (6 * F * (40 - x)) / (10 * t * t)));
        n++;
      });
      console.log(`plate t=${t} display: ${n} vertices, worst deviation ${(100 * worst).toFixed(1)} %`);
      expect(n).toBeGreaterThan(10);
      expect(worst).toBeLessThan(0.1);
    });

  it('one partly filled voxel (t = 0.7): colours follow the top-surface nodes, never mixed with the bottom side', () => {
    // the node values of a single 70 % voxel are themselves ~30 % low (one weight cannot match membrane and
    // bending stiffness at once); here only the sampling is checked: display = top-node field within 5 %
    const t = 0.7, r = plate(t);
    const { coords, stress } = r.r.fe;
    let zTop = -Infinity;
    for (let n = 0; n < coords.length / 3; n++) zTop = Math.max(zTop, coords[n * 3 + 2]);
    const byX = new Map<number, number[]>();
    for (let n = 0; n < coords.length / 3; n++) {
      const y = coords[n * 3 + 1];
      if (Math.abs(coords[n * 3 + 2] - zTop) > 1e-6 || y < 1 || y > 9) continue;
      const x = Math.round(coords[n * 3] * 1000) / 1000;
      if (!byX.has(x)) byX.set(x, []);
      byX.get(x)!.push(stress[n * 6]);
    }
    const xs = [...byX.keys()].sort((a, b) => a - b);
    const mean = (x: number) => { const l = byX.get(x)!; return l.reduce((a, b) => a + b, 0) / l.length; };
    let worst = 0;
    forTop(r, t, (v, x) => {
      const i = xs.findIndex((q) => q >= x);
      const x1 = xs[i], x0 = xs[Math.max(0, i - 1)];
      const ref = x1 === x0 ? mean(x1) : mean(x0) + ((mean(x1) - mean(x0)) * (x - x0)) / (x1 - x0);
      worst = Math.max(worst, relErr(r.sL[v * 6], ref));
    });
    console.log(`plate t=0.7 display vs top nodes: worst ${(100 * worst).toFixed(1)} %`);
    expect(worst).toBeLessThan(0.05);
  });

  it('thick cantilever: display maximum within 5 % of the surface-node maximum', () => {
    const m = beam(100, 10, 10);
    const r = runAnalysis({
      mesh: m, material: mat, voxelSize: 1, selfWeight: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 1, dir: [0, 0, -1] }],
    });
    const { coords, stress } = r.fe;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let n = 0; n < coords.length / 3; n++)
      for (let d = 0; d < 3; d++) { lo[d] = Math.min(lo[d], coords[n * 3 + d]); hi[d] = Math.max(hi[d], coords[n * 3 + d]); }
    let nodeMax = 0;
    for (let n = 0; n < coords.length / 3; n++) {
      let surf = false;
      for (let d = 0; d < 3; d++) if (Math.abs(coords[n * 3 + d] - lo[d]) < 1e-6 || Math.abs(coords[n * 3 + d] - hi[d]) < 1e-6) surf = true;
      if (surf) nodeMax = Math.max(nodeMax, vonMises6(stress, n * 6));
    }
    const sL = r.data.display.cases[0].sL;
    let dispMax = 0;
    for (let v = 0; v < sL.length / 6; v++) dispMax = Math.max(dispMax, vonMises6(sL, v * 6));
    console.log(`cantilever display max ${dispMax.toFixed(3)} surface-node max ${nodeMax.toFixed(3)}`);
    expect(relErr(dispMax, nodeMax)).toBeLessThan(0.05);
  });
});

describe('smoothing at the edges of thin walls (B7)', () => {
  it('one-voxel plate under bending: the edge nodes keep the bending stress (not averaged over the thickness)', () => {
    const L = 40, b = 10, t = 1, kg = 0.02;
    const m = boxMesh([0, 0, 0], [L, b, t]);
    const r = runAnalysis({
      mesh: m, material: mat, voxelSize: 1, selfWeight: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg }],
    });
    const F = kg * G_N_PER_KG;
    const { coords, stress } = r.fe;
    let worst = 0, n = 0;
    for (let i = 0; i < coords.length / 3; i++) {
      const x = coords[i * 3], y = coords[i * 3 + 1], z = coords[i * 3 + 2];
      if (x < 5 || x > 35 || (y > 1e-6 && y < b - 1e-6) || (z > 1e-6 && z < t - 1e-6)) continue;
      const ref = ((z > t / 2 ? 1 : -1) * 6 * F * (L - x)) / (b * t * t);
      worst = Math.max(worst, relErr(stress[i * 6], ref));
      n++;
    }
    console.log(`thin plate edges: ${n} nodes, worst ${(100 * worst).toFixed(1)} %`);
    expect(n).toBeGreaterThan(20);
    // edge nodes: plane stress at the free edge, the beam value within 10 %
    expect(worst).toBeLessThan(0.1);
  });
});
