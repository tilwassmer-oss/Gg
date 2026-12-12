import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { DEFAULT_MATERIALS, PLASTIC_COMPRESSION, compressionRatio, flowCurve, fractureStrainFactor, type Material } from '../src/core/materials';
import { equivalentStress, vonMises6 } from '../src/core/tensor';
import { evaluateScenario } from '../src/core/whatif';
import { beam, facesWithNormal, relErr } from './helpers';

const PLA = DEFAULT_MATERIALS.find((m) => m.id === 'pla')!;
const S235 = DEFAULT_MATERIALS.find((m) => m.id === 's235')!;

describe('pressure-dependent yield (Raghava paraboloid)', () => {
  it('r = 1 is von Mises', () => {
    const s = [30, -10, 5, 4, -2, 7];
    expect(equivalentStress(s, 0, 1)).toBe(vonMises6(s, 0));
  });
  it('uniaxial tension σ and uniaxial compression r·σ are both at the limit σ', () => {
    for (const r of [1, 1.3, 2]) {
      expect(equivalentStress([40, 0, 0, 0, 0, 0], 0, r)).toBeCloseTo(40, 9);
      expect(equivalentStress([0, -40 * r, 0, 0, 0, 0], 0, r)).toBeCloseTo(40, 9);
    }
  });
  it('pure shear lies between tension and compression', () => {
    const r = 1.3, tau = 20;
    const eq = equivalentStress([0, 0, 0, tau, 0, 0], 0, r);
    // no hydrostatic part: σeq = √3·τ/√r
    expect(eq).toBeCloseTo((Math.sqrt(3) * tau) / Math.sqrt(r), 9);
  });
  it('compression ratio: metals 1, plastics the default, own value wins', () => {
    expect(compressionRatio(S235)).toBe(1);
    expect(compressionRatio(PLA)).toBe(1.45);
    expect(compressionRatio({ ...PLA, id: 'own', compression: undefined })).toBe(PLASTIC_COMPRESSION);
    expect(compressionRatio({ ...PLA, compression: 1.8 })).toBe(1.8);
    expect(compressionRatio({ ...PLA, compression: 0.5 })).toBe(1);
    expect(flowCurve(PLA).ratio).toBe(1.45);
  });
});

describe('ductile fracture strain vs stress triaxiality', () => {
  it('is 1 in uniaxial tension, lower in multiaxial tension, higher in shear', () => {
    expect(fractureStrainFactor(1 / 3)).toBeCloseTo(1, 12);
    expect(fractureStrainFactor(2 / 3)).toBeLessThan(1);
    expect(fractureStrainFactor(0)).toBeGreaterThan(1);
  });
  it('continuous, and unbounded towards -1/3 (compression-shear)', () => {
    expect(fractureStrainFactor(-1e-9)).toBeCloseTo(fractureStrainFactor(0), 6);
    expect(fractureStrainFactor(-0.2)).toBeGreaterThan(fractureStrainFactor(0));
    expect(fractureStrainFactor(-1 / 3 + 1e-4)).toBeGreaterThan(50);
  });
  it('no ductile fracture below the cut-off triaxiality -1/3', () => {
    expect(fractureStrainFactor(-1 / 3)).toBe(Infinity);
    expect(fractureStrainFactor(-0.6)).toBe(Infinity);
    expect(fractureStrainFactor(NaN)).toBe(Infinity);
  });
});

describe('linear evaluation with pressure-dependent yield', () => {
  const m = beam(20, 6, 6);
  const run = (dir: [number, number, number], material: Material) =>
    runAnalysis({
      mesh: m, material, mode: 'fast', selfWeight: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 10, dir }],
    });
  it('a plastic bar carries r times more in compression than in tension', () => {
    const t = run([1, 0, 0], PLA), c = run([-1, 0, 0], PLA);
    const ht = evaluateScenario(t.data, { kg: 10, material: PLA, limits: DEFAULT_LIMITS }).linearHoldsFactor!;
    const hc = evaluateScenario(c.data, { kg: 10, material: PLA, limits: DEFAULT_LIMITS }).linearHoldsFactor!;
    expect(relErr(hc / ht, compressionRatio(PLA))).toBeLessThan(0.03);
  });
  it('a metal bar is symmetric', () => {
    const t = run([1, 0, 0], S235), c = run([-1, 0, 0], S235);
    const ht = evaluateScenario(t.data, { kg: 10, material: S235, limits: DEFAULT_LIMITS }).linearHoldsFactor!;
    const hc = evaluateScenario(c.data, { kg: 10, material: S235, limits: DEFAULT_LIMITS }).linearHoldsFactor!;
    expect(relErr(hc, ht)).toBeLessThan(1e-6);
  });
});

describe('non-linear failure under compression', () => {
  it('plastic PLA bar: tension fails at Rm·A, compression at r·Rm·A', () => {
    const m = beam(20, 6, 6);
    const run = (dir: [number, number, number]) => runAnalysis({
      mesh: m, material: PLA, voxelSize: 1, selfWeight: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 100, dir }],
      nonlinear: { plastic: true, geometric: false },
    }).data.nonlinear!;
    const t = run([1, 0, 0]), c = run([-1, 0, 0]);
    const N = 100 * 9.81;
    // perfectly plastic beyond ε_u under load control: collapse or fracture, both at Rm·A
    expect(['fracture', 'collapse']).toContain(t.failure);
    expect(relErr(t.failFactor! * N, PLA.strength * 36)).toBeLessThan(0.04);
    expect(c.failure).not.toBe('fracture');
    expect(relErr(c.failFactor! * N, compressionRatio(PLA) * PLA.strength * 36)).toBeLessThan(0.04);
  }, 300000);

  it('a ductile block in compression does not fracture', () => {
    const m = beam(12, 6, 6);
    const r = runAnalysis({
      mesh: m, material: S235, voxelSize: 1, selfWeight: false, mode: 'fast',
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 100, dir: [-1, 0, 0] }],
      nonlinear: { plastic: true, geometric: false },
    });
    expect(r.data.nonlinear!.failure).not.toBe('fracture');
  }, 120000);
});
