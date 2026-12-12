/** Advanced features: support forces, stiffness, remote / bearing / torque loads, axis locks, load cases, layer adhesion. */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { distributeLoad } from '../src/core/loads';
import { DEFAULT_MATERIALS, G_N_PER_KG, layerAllowable } from '../src/core/materials';
import { selectTriangles } from '../src/core/mesh';
import { eigSym3 } from '../src/core/supports';
import { layerStress, principal3 } from '../src/core/tensor';
import { voxelize } from '../src/core/voxelize';
import { evaluateScenario, reactionsFor } from '../src/core/whatif';
import { beam, beamTwoHoles, boxWithHoleY, facesWithNormal, holeTriangles, meanOver, relErr } from './helpers';

const mat = DEFAULT_MATERIALS[0];
const E = mat.E, G = E / (2 * (1 + mat.nu));
const sum = (vs: number[][]) => [0, 1, 2].map((k) => vs.reduce((a, v) => a + v[k], 0));

describe('tensor helpers', () => {
  it('principal stresses match the Jacobi eigen solver', () => {
    const s = [3, -1, 2, 0.7, -1.2, 0.4];
    const ref = eigSym3([[s[0], s[3], s[5]], [s[3], s[1], s[4]], [s[5], s[4], s[2]]]).values.sort((a, b) => b - a);
    const p = principal3(s);
    for (let i = 0; i < 3; i++) expect(p[i]).toBeCloseTo(ref[i], 9);
    expect(principal3([5, 1, -2, 0, 0, 0])).toEqual([5, 1, -2]);
  });

  it('layer stresses: normal and shear on the plane', () => {
    const { sn, tau } = layerStress([10, 0, 4, 0, 0, 3], 0, [0, 0, 1]);
    expect(sn).toBeCloseTo(4, 12);
    expect(tau).toBeCloseTo(3, 12);
  });
});

describe('support forces and stiffness', () => {
  const m = beam(100, 10, 10);
  const r = runAnalysis({
    mesh: m, material: mat, mode: 'fast', selfWeight: true,
    fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 1 }],
  });

  it('sum of support forces equals applied load plus weight', () => {
    const R = reactionsFor(r.data, { material: mat, limits: DEFAULT_LIMITS });
    const total = sum(R);
    const weightN = (mat.density * 10 * 10 * 100 / 1000) * 1e-3 * G_N_PER_KG;
    expect(total[0]).toBeCloseTo(0, 6);
    expect(total[1]).toBeCloseTo(0, 6);
    expect(relErr(-total[2], G_N_PER_KG + weightN)).toBeLessThan(1e-6);
  });

  it('stiffness F/δ matches the beam end deflection and the hand calculation', () => {
    const ev = evaluateScenario(r.data, { material: mat, limits: DEFAULT_LIMITS });
    expect(ev.stiffness?.kind).toBe('force');
    const k = ev.stiffness!.kind === 'force' ? ev.stiffness!.NPerMm : 0;
    const I = 10 * 10 ** 3 / 12;
    const kRef = 1 / (100 ** 3 / (3 * E * I) + 100 / ((5 / 6) * G * 100));
    console.log(`stiffness ${k.toFixed(2)} N/mm, ref ${kRef.toFixed(2)}`);
    expect(relErr(k, kRef)).toBeLessThan(0.15);
    // same material → scaling with E
    const ev2 = evaluateScenario(r.data, { material: DEFAULT_MATERIALS.find((x) => x.id === 'abs')!, limits: DEFAULT_LIMITS });
    expect(ev2.stiffness!.kind === 'force' && ev2.stiffness!.NPerMm).toBeCloseTo((k * DEFAULT_MATERIALS.find((x) => x.id === 'abs')!.E) / E, 6);
  });

  it('two pins each carry half of a central load', () => {
    const mb = beamTwoHoles();
    const rb = runAnalysis({
      mesh: mb, material: mat, mode: 'fast', selfWeight: false,
      supports: [
        { type: 'pin', triangles: holeTriangles(mb, 5, 5, 2) },
        { type: 'pin', triangles: holeTriangles(mb, 115, 5, 2) },
      ],
      loads: [{ triangles: selectTriangles(mb, (x, _y, _z, n) => n[2] > 0.99 && Math.abs(x - 60) < 3), kg: 2 }],
    });
    const R = reactionsFor(rb.data, { material: mat, limits: DEFAULT_LIMITS });
    for (const Ri of R) expect(relErr(-Ri[2], G_N_PER_KG)).toBeLessThan(0.02);
    expect(relErr(-sum(R)[2], 2 * G_N_PER_KG)).toBeLessThan(1e-6);
  });
});

describe('load types', () => {
  it('remote load = force plus moment (P − c) × F', () => {
    const m = beam(100, 10, 10);
    const base = { mesh: m, material: mat, mode: 'fast' as const, selfWeight: false, fixed: facesWithNormal(m, 0, -1) };
    const end = facesWithNormal(m, 0, 1);
    const plain = runAnalysis({ ...base, loads: [{ triangles: end, kg: 1 }] });
    const remote = runAnalysis({ ...base, loads: [{ triangles: end, kg: 1, kind: 'remote', point: [150, 5, 5] }] });
    // bending moment at x = 50: plain F·50, remote F·100
    const h = plain.voxelSize;
    let xs = 0;
    for (let n = 0; n < plain.fe.coords.length / 3; n++) if (Math.abs(plain.fe.coords[n * 3] - 50) < 0.51 * h) { xs = plain.fe.coords[n * 3]; break; }
    const top = (r: typeof plain) => meanOver(r.fe, r.fe.stress, 6, 0, (x, _y, z) => Math.abs(x - xs) < 1e-6 && Math.abs(z - 10) < 1e-6);
    expect(relErr(top(remote) / top(plain), (150 - xs) / (100 - xs))).toBeLessThan(0.02);
    // the total force is unchanged
    const R = reactionsFor(remote.data, { material: mat, limits: DEFAULT_LIMITS });
    expect(relErr(-sum(R)[2], G_N_PER_KG)).toBeLessThan(1e-6);
  });

  it('bearing load acts only on the half of the hole facing the load', () => {
    const m = boxWithHoleY(60, 10, 10, 5, 5, 2);
    const g = voxelize(m, 0.5);
    const f = distributeLoad(g, m, { triangles: holeTriangles(m, 5, 5, 2), kg: 1, kind: 'bearing', dir: [0, 0, -1] }, () => true)!;
    const gx = g.nx + 1, gy = g.ny + 1;
    let total = 0;
    for (const [gn, v] of f) {
      const z = g.origin[2] + Math.floor(gn / (gx * gy)) * g.h;
      if (Math.hypot(...v) > 1e-12) expect(z).toBeLessThanOrEqual(5 + 1e-9);
      total += v[2];
    }
    expect(total).toBeCloseTo(-G_N_PER_KG, 9);
  });

  it('torque on a square bar: shear stress and twist (Saint-Venant)', () => {
    const a = 10, Lb = 100;
    const m = beam(Lb, a, a);
    const T = 1; // N·m
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'accurate', selfWeight: false, fixed: facesWithNormal(m, 0, -1),
      loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 0, kind: 'torque', torqueNm: T }],
    });
    const Tn = T * 1000;
    const tauRef = Tn / (0.208 * a ** 3);
    const h = r.voxelSize;
    let xs = 0;
    for (let n = 0; n < r.fe.coords.length / 3; n++) if (Math.abs(r.fe.coords[n * 3] - 50) < 0.51 * h) { xs = r.fe.coords[n * 3]; break; }
    // shear τ_xy at the middle of the face z = 0 ... use τ_zx at y = 0 face middle
    const tau = Math.abs(meanOver(r.fe, r.fe.stress, 6, 5, (x, y, z) => Math.abs(x - xs) < 1e-6 && Math.abs(y) < 1e-6 && Math.abs(z - 5) < 0.51 * h));
    // twist: rotation of the end face θ = T L / (G · 0.141 a⁴)
    const thetaRef = (Tn * Lb) / (G * 0.141 * a ** 4);
    const uz = meanOver(r.fe, r.fe.u, 3, 2, (x, y, z) => Math.abs(x - Lb) < 1e-6 && Math.abs(y - a) < 1e-6 && Math.abs(z - 5) < 0.51 * h);
    const theta = uz / (a / 2);
    const ev = evaluateScenario(r.data, { material: mat, limits: DEFAULT_LIMITS });
    console.log(`torsion tau ${tau.toFixed(3)} ref ${tauRef.toFixed(3)} | theta ${theta.toExponential(3)} ref ${thetaRef.toExponential(3)} | k ${JSON.stringify(ev.stiffness)}`);
    expect(relErr(tau, tauRef)).toBeLessThan(0.05);
    expect(relErr(theta, thetaRef)).toBeLessThan(0.05);
    expect(ev.stiffness?.kind).toBe('torque');
    const kRef = (Tn / thetaRef) / 1000 * (Math.PI / 180);
    expect(relErr(ev.stiffness!.kind === 'torque' ? ev.stiffness!.NmPerDeg : 0, kRef)).toBeLessThan(0.05);
  });
});

describe('supports locked per axis', () => {
  it('three faces each locked in their normal direction = exact uniaxial tension', () => {
    const m = beam(100, 10, 10);
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: false,
      supports: [
        { type: 'fixed', axes: [true, false, false], triangles: facesWithNormal(m, 0, -1) },
        { type: 'fixed', axes: [false, true, false], triangles: facesWithNormal(m, 1, -1) },
        { type: 'fixed', axes: [false, false, true], triangles: facesWithNormal(m, 2, -1) },
      ],
      loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 100, dir: [1, 0, 0] }],
    });
    const F = 100 * G_N_PER_KG;
    expect(relErr(r.maxStress, F / 100)).toBeLessThan(0.01);
    const R = reactionsFor(r.data, { material: mat, limits: DEFAULT_LIMITS });
    expect(relErr(R[0][0], F)).toBeLessThan(1e-6);
    expect(Math.abs(R[1][1]) + Math.abs(R[2][2])).toBeLessThan(1e-6 * F);
  });

  it('only one axis locked → underconstrained', () => {
    const m = beam(100, 10, 10);
    expect(() => runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: true, loads: [],
      supports: [{ type: 'fixed', axes: [false, false, true], triangles: facesWithNormal(m, 0, -1) }],
    })).toThrowError(/underconstrained/);
  });
});

describe('load cases', () => {
  it('each case equals a separate run, the envelope is the worst case', () => {
    const m = beam(100, 10, 10);
    const base = { mesh: m, material: mat, mode: 'fast' as const, selfWeight: true, fixed: facesWithNormal(m, 0, -1) };
    const end = facesWithNormal(m, 0, 1);
    const both = runAnalysis({ ...base, caseNames: ['down', 'side'], loads: [{ triangles: end, kg: 1 }, { triangles: end, kg: 3, dir: [0, 1, 0], case: 1 }] });
    const side = runAnalysis({ ...base, loads: [{ triangles: end, kg: 3, dir: [0, 1, 0] }] });
    const ev1 = evaluateScenario(both.data, { material: mat, limits: DEFAULT_LIMITS, caseIndex: 1 });
    expect(relErr(ev1.maxStress, side.maxStress)).toBeLessThan(1e-6);
    expect(relErr(ev1.holdsKg!, side.holdsKg!)).toBeLessThan(1e-6);
    const env = evaluateScenario(both.data, { material: mat, limits: DEFAULT_LIMITS, caseIndex: 'envelope' });
    const ev0 = evaluateScenario(both.data, { material: mat, limits: DEFAULT_LIMITS, caseIndex: 0 });
    expect(env.safetyFactor).toBe(Math.min(ev0.safetyFactor, ev1.safetyFactor));
    expect(env.caseIndex).toBe(1);
  });

  it('the envelope reports all values of the governing case (not mixed with the other cases)', () => {
    const m = beam(100, 10, 10);
    const end = facesWithNormal(m, 0, 1);
    // case 0: axial pull, high stress but little displacement (governs); case 1: bending, larger displacement
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: false, fixed: facesWithNormal(m, 0, -1), caseNames: ['pull', 'bend'],
      loads: [{ triangles: end, kg: 300, dir: [1, 0, 0] }, { triangles: end, kg: 1, case: 1 }],
    });
    const sc = { material: mat, limits: DEFAULT_LIMITS };
    const ev0 = evaluateScenario(r.data, { ...sc, caseIndex: 0 }), ev1 = evaluateScenario(r.data, { ...sc, caseIndex: 1 });
    expect(ev0.safetyFactor).toBeLessThan(ev1.safetyFactor);
    expect(ev1.maxDisplacement).toBeGreaterThan(ev0.maxDisplacement);
    const env = evaluateScenario(r.data, { ...sc, caseIndex: 'envelope' });
    expect(env.caseIndex).toBe(0);
    expect(env.maxDisplacement).toBe(ev0.maxDisplacement);
    expect(env.maxStress).toBe(ev0.maxStress);
  });
});

describe('layer adhesion', () => {
  const m = beam(100, 10, 10);
  const F = 50 * G_N_PER_KG;
  const r = runAnalysis({
    mesh: m, material: mat, mode: 'fast', selfWeight: false,
    supports: [
      { type: 'slide', triangles: facesWithNormal(m, 0, -1) },
      { type: 'slide', triangles: facesWithNormal(m, 1, -1) },
      { type: 'slide', triangles: facesWithNormal(m, 2, -1) },
    ],
    loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 50, dir: [1, 0, 0] }],
  });

  it('tension across the layers is checked against the layer strength', () => {
    const ev = evaluateScenario(r.data, { material: mat, limits: DEFAULT_LIMITS, printDir: [1, 0, 0] });
    const S = layerAllowable(mat);
    expect(ev.governing).toBe('layer');
    expect(relErr(ev.safetyFactor, S / (F / 100))).toBeLessThan(0.01);
    expect(relErr(ev.holdsKg!, (S * 100) / G_N_PER_KG)).toBeLessThan(0.01);
  });

  it('tension along the layers is not affected', () => {
    const iso = evaluateScenario(r.data, { material: mat, limits: DEFAULT_LIMITS });
    const ev = evaluateScenario(r.data, { material: mat, limits: DEFAULT_LIMITS, printDir: [0, 0, 1] });
    expect(ev.governing).toBe('vm');
    expect(ev.safetyFactor).toBeCloseTo(iso.safetyFactor, 9);
    expect(ev.holdsKg!).toBeCloseTo(iso.holdsKg!, 6);
  });
});
