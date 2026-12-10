/**
 * Accuracy when the geometry does not fit the voxel grid: wall thicknesses that are no multiple of the voxel
 * size, and printed parts with walls and infill.
 */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS, G_N_PER_KG } from '../src/core/materials';
import { beam, facesWithNormal, relErr } from './helpers';

const mat = { ...DEFAULT_MATERIALS[0] };
const E = mat.E, G = E / (2 * (1 + mat.nu)), KAPPA = 5 / 6;

function cantilever(t: number, h: number, extra: Record<string, unknown> = {}) {
  const L = 100, b = 10, kg = 1;
  const m = beam(L, b, t);
  const r = runAnalysis({
    mesh: m, material: mat, voxelSize: h, selfWeight: false,
    fixed: facesWithNormal(m, 0, -1),
    loads: [{ triangles: facesWithNormal(m, 0, 1), kg, dir: [0, 0, -1] }],
    ...extra,
  });
  const F = kg * G_N_PER_KG, I = (b * t ** 3) / 12, A = b * t;
  const tipRef = (F * L ** 3) / (3 * E * I) + (F * L) / (KAPPA * G * A);
  // bending stress on the top fibre at x = 50 (nodes nearest to x = 50, topmost layer)
  const { coords, stress } = r.fe;
  let zTop = -Infinity, xs = 0, dbest = Infinity;
  for (let n = 0; n < coords.length / 3; n++) {
    zTop = Math.max(zTop, coords[n * 3 + 2]);
    const d = Math.abs(coords[n * 3] - 50);
    if (d < dbest) { dbest = d; xs = coords[n * 3]; }
  }
  let s = 0, c = 0;
  for (let n = 0; n < coords.length / 3; n++)
    if (Math.abs(coords[n * 3] - xs) < 1e-6 && Math.abs(coords[n * 3 + 2] - zTop) < 1e-6) { s += stress[n * 6]; c++; }
  const sRef = (F * (L - xs) * (t / 2)) / I;
  return { r, tip: r.maxDisplacement, tipRef, s: s / c, sRef };
}

describe('wall thickness not a multiple of the voxel size', () => {
  for (const t of [6.3, 5.7, 2.4]) {
    it(`cantilever t = ${t} mm with 1 mm voxels`, () => {
      const { tip, tipRef, s, sRef } = cantilever(t, 1);
      console.log(`t=${t}: tip ${tip.toFixed(4)} ref ${tipRef.toFixed(4)} (${(100 * (tip / tipRef - 1)).toFixed(1)} %), ` +
        `stress ${s.toFixed(3)} ref ${sRef.toFixed(3)} (${(100 * (s / sRef - 1)).toFixed(1)} %)`);
      expect(relErr(tip, tipRef)).toBeLessThan(0.05);
      expect(relErr(s, sRef)).toBeLessThan(0.05);
    });
  }
});

describe('printed walls and sparse infill', () => {
  it('10 × 10 beam with 1 mm walls and no infill behaves like the hollow section', () => {
    const solid = cantilever(10, 0.5);
    const hollow = cantilever(10, 0.5, { print: { wall: 1, infill: 0 } });
    // bending dominated: deflection ratio ≈ I_solid / I_hollow; material volume = outer shell incl. end caps
    const ratioRef = 10 ** 4 / (10 ** 4 - 8 ** 4);
    const ratio = hollow.tip / solid.tip;
    const massRef = (100 * 10 * 10 - 98 * 8 * 8) / (100 * 10 * 10);
    const mass = hollow.r.data.base.solidVolume! / solid.r.data.base.solidVolume!;
    console.log(`hollow: deflection ×${ratio.toFixed(3)} ref ×${ratioRef.toFixed(3)}, mass ×${mass.toFixed(3)} ref ×${massRef.toFixed(3)}`);
    expect(relErr(ratio, ratioRef)).toBeLessThan(0.08);
    expect(relErr(mass, massRef)).toBeLessThan(0.05);
  });

  it('infill adds stiffness and mass between hollow and solid', () => {
    const hollow = cantilever(10, 0.5, { print: { wall: 1, infill: 0 } });
    const filled = cantilever(10, 0.5, { print: { wall: 1, infill: 0.2 } });
    const solid = cantilever(10, 0.5);
    expect(filled.tip).toBeLessThan(hollow.tip);
    expect(filled.tip).toBeGreaterThan(solid.tip);
    const v = (c: typeof solid) => c.r.data.base.solidVolume!;
    expect(v(filled)).toBeGreaterThan(v(hollow));
    expect(v(filled)).toBeLessThan(v(solid));
  });
});
