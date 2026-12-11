import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { DEFAULT_MATERIALS, flowCurve, type Material } from '../src/core/materials';
import { evaluateScenario, nonlinearStepData, scaleResult } from '../src/core/whatif';
import { beam, facesWithNormal, relErr } from './helpers';

const S235 = DEFAULT_MATERIALS.find((m) => m.id === 's235')!;
const G = 9.81;

describe('flow curve', () => {
  it('metals: yield = strength, Rm and elongation from the table', () => {
    const f = flowCurve(S235);
    expect(f.yield).toBe(235);
    expect(f.ultimate).toBe(360);
    expect(f.epsF).toBeCloseTo(0.26 - 360 / S235.E, 9);
    expect(f.epsU).toBeLessThanOrEqual(f.epsF);
  });
  it('plastics: strength is the tensile strength, yield below it', () => {
    const pla = DEFAULT_MATERIALS.find((m) => m.id === 'pla')!;
    const f = flowCurve(pla);
    expect(f.ultimate).toBe(pla.strength);
    expect(f.yield).toBeLessThan(f.ultimate);
  });
});

describe('non-linear analysis', () => {
  it('bar in tension fails at Rm·A (plastic)', () => {
    const m = beam(40, 6, 6);
    const r = runAnalysis({
      mesh: m, material: S235, voxelSize: 1, selfWeight: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 100, dir: [1, 0, 0] }],
      nonlinear: { plastic: true, geometric: false },
    });
    const nl = r.data.nonlinear!;
    expect(nl.failFactor).not.toBeNull();
    // Rm·A = 360 · 36 N
    expect(relErr(nl.failFactor! * 100 * G, 360 * 36)).toBeLessThan(0.04);
    // far beyond the linear (elastic, characteristic) limit 235·36
    expect(nl.failFactor! / nl.linearFactor).toBeGreaterThan(1.4);
    expect(nl.curve.length).toBeGreaterThan(2);
    for (let i = 1; i < nl.curve.length; i++) expect(nl.curve[i].factor).toBeGreaterThan(nl.curve[i - 1].factor);
    expect(nl.steps.at(-1)!.nodes.peeq.some((p) => p > 0.002)).toBe(true);
    // the failure load lies in the bracket, which is at most 2 % wide (no mode given: accurate bracketing)
    const [lo, hi] = nl.bracket!;
    expect(lo).toBeLessThanOrEqual(nl.failFactor!);
    expect(hi).toBeGreaterThanOrEqual(nl.failFactor!);
    expect(hi - lo).toBeLessThanOrEqual(0.02 * hi + 1e-12);
  }, 120000);

  it('cantilever forms a plastic hinge near Mp/L (perfectly plastic)', () => {
    const m = beam(40, 6, 6);
    const pp: Material = { ...S235, ultimate: 235, elongation: 50 };
    const r = runAnalysis({
      mesh: m, material: pp, voxelSize: 1, selfWeight: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 10, dir: [0, 0, -1] }],
      nonlinear: { plastic: true, geometric: false },
    });
    const nl = r.data.nonlinear!;
    const Pp = (235 * 6 * 36) / 4 / 40; // Mp / L
    const P = nl.failFactor! * 10 * G;
    expect(P).toBeGreaterThan(0.95 * Pp);
    expect(P).toBeLessThan(1.2 * Pp);
  }, 120000);

  it('elastica: large deflection of a slender cantilever (geometric)', () => {
    const L = 60, b = 2;
    const m = beam(L, b, b);
    const el: Material = { ...S235, strength: 1e5 };
    const EI = (S235.E * b ** 4) / 12;
    const r = runAnalysis({
      mesh: m, material: el, voxelSize: 1, selfWeight: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: EI / L ** 2 / G, dir: [0, 0, -1] }],
      nonlinear: { plastic: false, geometric: true, upTo: 1 },
    });
    const nl = r.data.nonlinear!;
    const st = nl.steps.at(-1)!;
    expect(st.factor).toBeCloseTo(1, 6);
    let w = 0;
    for (let i = 0; i < st.nodes.u.length; i += 3) w = Math.min(w, st.nodes.u[i + 2]);
    // PL²/EI = 1: tip deflection 0.302 L (linear theory: L/3); the coarse mesh is slightly stiff
    expect(relErr(-w, 0.302 * L)).toBeLessThan(0.06);
    expect(-w).toBeLessThan(0.99 * (L / 3));
  }, 240000);

  describe('evaluation', () => {
    const m = beam(20, 4, 4);
    const r = runAnalysis({
      mesh: m, material: S235, voxelSize: 1, selfWeight: false,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 100, dir: [1, 0, 0] }],
      nonlinear: { plastic: true, geometric: false },
    });
    const nl = r.data.nonlinear!;
    const sc = { material: S235, limits: DEFAULT_LIMITS, caseIndex: 0, factor: 1 };

    it('uses the failure load of the non-linear run', () => {
      const ev = evaluateScenario(r.data, sc);
      expect(ev.basis).toBe('nonlinear');
      expect(ev.expectedFactor).toBeCloseTo(nl.failFactor!, 9);
      expect(ev.holdsFactor).toBeCloseTo(nl.failFactor! * S235.reduction, 9);
      expect(ev.safetyFactor).toBeCloseTo(nl.failFactor! * S235.reduction, 9);
      expect(ev.holdsKg).toBeCloseTo(nl.failFactor! * S235.reduction * 100, 6);
      const ev2 = evaluateScenario(r.data, { ...sc, factor: 2 });
      expect(ev2.safetyFactor).toBeCloseTo(ev.safetyFactor / 2, 9);
    });

    it('falls back to the linear evaluation for another material', () => {
      const other = { ...sc, material: DEFAULT_MATERIALS.find((x) => x.id === 's355')! };
      expect(evaluateScenario(r.data, other).basis).toBe('linear');
      // the material comparison stays linear for every row, the computed material included
      const lin = evaluateScenario(r.data, { ...sc, linearOnly: true });
      expect(lin.basis).toBe('linear');
      expect(lin.holdsFactor).toBeCloseTo(lin.linearHoldsFactor!, 12);
    });

    it('scaling the load keeps the failure load in kg', () => {
      const s = scaleResult(r.data, [2]);
      expect(s.nonlinear!.failFactor).toBeCloseTo(nl.failFactor! / 2, 12);
      const ev = evaluateScenario(s, sc);
      expect(ev.holdsKg).toBeCloseTo(nl.failFactor! * S235.reduction * 100, 6);
    });

    it('step view shows the step fields', () => {
      const k = nl.steps.length - 1;
      const d = nonlinearStepData(r.data, k);
      expect(d.nodes.cases[0].sL).toBe(nl.steps[k].nodes.s);
      expect(d.base.cases[0].totalKg).toBeCloseTo(100 * nl.steps[k].factor, 9);
      const ev = evaluateScenario(d, { material: S235, limits: DEFAULT_LIMITS, caseIndex: 0, factor: 1 });
      expect(ev.maxStress).toBeGreaterThan(235);
    });
  });
});
