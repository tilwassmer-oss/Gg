import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { beddingModulus, BED_PRESETS } from '../src/core/supports';
import { beam, facesWithNormal, relErr } from './helpers';

const PLA = DEFAULT_MATERIALS[0];
const G = 9.81;

describe('compliant supports (elastic bedding)', () => {
  const m = beam(100, 10, 10);
  const end = facesWithNormal(m, 0, 1);
  const run = (bed: { E: number; nu: number } | null, h: number, dir: [number, number, number]) => runAnalysis({
    mesh: m, material: PLA, voxelSize: h, selfWeight: false,
    supports: [{ type: 'fixed', triangles: facesWithNormal(m, 0, -1), bed }],
    loads: [{ triangles: end, kg: 10, dir }], refine: false,
  });

  it('tension: extra elongation = F / (c·A)', () => {
    const steel = BED_PRESETS.plastic;
    const rigid = run(null, 1, [1, 0, 0]), soft = run(steel, 1, [1, 0, 0]);
    const F = 10 * G, c = beddingModulus(steel.E, steel.nu, 100);
    const ux = (r: typeof rigid) => { let v = 0; const u = r.fe.u; for (let i = 0; i < u.length; i += 3) v = Math.max(v, u[i]); return v; };
    expect(relErr(ux(soft) - ux(rigid), F / (c * 100))).toBeLessThan(0.05);
    // reactions still balance the load
    const R = soft.data.reactions[0].L[0];
    expect(relErr(R[0], F)).toBeLessThan(0.005);
  });

  it('bending: compliant clamp yields, stresses away from the rim as with a rigid one', () => {
    const rigid = run(null, 0.5, [0, 0, -1]), steel = run(BED_PRESETS.steel, 0.5, [0, 0, -1]), soft = run(BED_PRESETS.plastic, 0.5, [0, 0, -1]);
    expect(steel.maxDisplacement).toBeGreaterThan(rigid.maxDisplacement);
    expect(soft.maxDisplacement).toBeGreaterThan(1.1 * steel.maxDisplacement);
    expect(relErr(steel.maxStress, rigid.maxStress)).toBeLessThan(0.05);
  }, 60000);
});
