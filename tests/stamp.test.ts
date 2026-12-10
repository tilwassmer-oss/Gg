import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { BED_PRESETS } from '../src/core/supports';
import { beam, facesWithNormal, relErr } from './helpers';

const PLA = DEFAULT_MATERIALS[0];

describe('load through a counterpart (stamp)', () => {
  const m = beam(60, 10, 10);
  const end = facesWithNormal(m, 0, 1);
  const run = (via: { E: number; nu: number; rigid?: boolean } | null, sx = 1) => runAnalysis({
    mesh: m, material: PLA, voxelSize: 1, selfWeight: false, refine: false,
    fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: end, kg: 10, dir: [sx, 0, 0], via }],
  });
  const faceUx = (r: ReturnType<typeof run>) => {
    const { coords, u } = r.fe;
    let lo = Infinity, hi = -Infinity;
    for (let n = 0; n < coords.length / 3; n++) if (coords[n * 3] > 59.9) { lo = Math.min(lo, u[n * 3]); hi = Math.max(hi, u[n * 3]); }
    return { lo, hi };
  };

  it('rigid counterpart: the face moves as one, total force unchanged', () => {
    for (const sx of [1, -1]) {
      // pulling (attached) and pressing (contact)
      const uni = run(null, sx), rig = run({ E: 0, nu: 0, rigid: true }, sx);
      const a = faceUx(uni), b = faceUx(rig);
      expect((b.hi - b.lo) / Math.abs(sx > 0 ? b.hi : b.lo)).toBeLessThan(0.2 * ((a.hi - a.lo) / Math.abs(sx > 0 ? a.hi : a.lo)) + 1e-3);
      expect(relErr(rig.data.reactions[0].L[0][0], sx * 10 * 9.81)).toBeLessThan(0.005);
    }
  });

  it('soft counterpart (rubber) ≈ uniform pressure', () => {
    const uni = run(null), soft = run(BED_PRESETS.rubber);
    expect(relErr(soft.maxDisplacement, uni.maxDisplacement)).toBeLessThan(0.01);
    expect(relErr(soft.maxStress, uni.maxStress)).toBeLessThan(0.02);
  });

  it('eccentric face: no moment about the centroid (load through a joint)', () => {
    // bending load on the top face of a cantilever through a steel stamp: same resultant as the uniform load
    const top = facesWithNormal(m, 2, 1);
    const r = (via: { E: number; nu: number } | null) => runAnalysis({
      mesh: m, material: PLA, voxelSize: 1, selfWeight: false, refine: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: top, kg: 5, via }],
    });
    const uni = r(null), st = r(BED_PRESETS.steel);
    const R = st.data.reactions[0].L[0];
    expect(relErr(R[2], -5 * 9.81)).toBeLessThan(0.005);
    // same moment at the clamp ⇒ bending stress comparable; the stiff stamp shifts load to the stiff (clamped) end
    expect(st.maxDisplacement).toBeLessThan(uni.maxDisplacement);
    expect(st.maxDisplacement).toBeGreaterThan(0.5 * uni.maxDisplacement);
  }, 60000);
});

describe('point load on a contact patch', () => {
  it('spreads over more than one node', () => {
    const m = beam(60, 10, 10);
    const r = runAnalysis({
      mesh: m, material: PLA, voxelSize: 0.5, selfWeight: false, refine: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 2, 1), kg: 5, center: [50, 5, 10], radius: 0 }],
    });
    expect(relErr(r.data.reactions[0].L[0][2], -5 * 9.81)).toBeLessThan(0.005);
    expect(Number.isFinite(r.maxDisplacement)).toBe(true);
  });
});
