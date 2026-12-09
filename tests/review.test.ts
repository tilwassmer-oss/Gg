/**
 * Cases from an external code review: notch stresses at holes, one-voxel-thin walls,
 * pin-loaded lugs and coarsely faceted holes.
 */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS, G_N_PER_KG } from '../src/core/materials';
import { boxMesh, floodSelectHole, selectTriangles, triangleAdjacency } from '../src/core/mesh';
import { fitPinAxis } from '../src/core/supports';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { evaluateScenario } from '../src/core/whatif';
import { boxWithHoleY, facesWithNormal, holeTriangles, meanOver, relErr } from './helpers';

const mat = DEFAULT_MATERIALS[0];

describe('notch stress at a hole (Heywood)', () => {
  it('plate with a central hole under tension, d/W = 0.25: maximum within 6 % of Kt·σnet', () => {
    // plate 120 (x) × 4 (y, thickness) × 40 (z, width), hole Ø10 at the centre
    const L = 120, t = 4, W = 40, d = 10;
    const m = boxWithHoleY(L, t, W, L / 2, W / 2, d / 2, 64);
    const kg = 10;
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'accurate', selfWeight: false,
      fixed: selectTriangles(m, (x, _y, _z, n) => n[0] < -0.99 && x < 1e-6),
      loads: [{ triangles: selectTriangles(m, (x, _y, _z, n) => n[0] > 0.99 && x > L - 1e-6), kg, dir: [1, 0, 0] }],
    });
    const F = kg * G_N_PER_KG;
    const Kt = 2 + (1 - d / W) ** 3; // Heywood, net section
    const ref = (Kt * F) / ((W - d) * t);
    const wp = r.weakPoint!;
    console.log(`hole: max ${r.maxStress.toFixed(3)} ref ${ref.toFixed(3)} at ${wp.map((v) => v.toFixed(1))} h=${r.voxelSize.toFixed(2)}`);
    expect(Math.hypot(wp[0] - L / 2, wp[2] - W / 2)).toBeLessThan(d / 2 + 2 * r.voxelSize);
    expect(relErr(r.maxStress, ref)).toBeLessThan(0.06);
  });
});

describe('one-voxel-thin wall', () => {
  it('cantilever plate one voxel thick: bending stress at the surface within 5 % of beam theory', () => {
    const L = 40, b = 10, t = 1;
    const m = boxMesh([0, 0, 0], [L, b, t]);
    const kg = 0.02;
    const r = runAnalysis({
      mesh: m, material: mat, voxelSize: 1, selfWeight: false,
      fixed: facesWithNormal(m, 0, -1),
      loads: [{ triangles: facesWithNormal(m, 0, 1), kg }],
    });
    expect(r.voxels).toBe(L * b);
    const F = kg * G_N_PER_KG;
    const x = L / 2;
    const ref = (6 * F * (L - x)) / (b * t * t);
    const top = meanOver(r.fe, r.fe.stress, 6, 0, (xx, y, z) => Math.abs(xx - x) < 1e-6 && z > t - 1e-6 && y > 1 && y < b - 1);
    const bot = meanOver(r.fe, r.fe.stress, 6, 0, (xx, y, z) => Math.abs(xx - x) < 1e-6 && z < 1e-6 && y > 1 && y < b - 1);
    console.log(`thin plate: top ${top.toFixed(3)} bottom ${bot.toFixed(3)} ref ±${ref.toFixed(3)}`);
    expect(relErr(top, ref)).toBeLessThan(0.05);
    expect(relErr(bot, -ref)).toBeLessThan(0.05);
  });
});

describe('pin-loaded lug', () => {
  it('the hole region is evaluated: weak point at the hole, stress above the net-section value', () => {
    // lug 60 (x) × 5 (y) × 30 (z), hole Ø10 at x = 45; clamped at x = 0, pin pulls in +x
    const m = boxWithHoleY(60, 5, 30, 45, 15, 5, 64);
    const kg = 20;
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: false,
      fixed: selectTriangles(m, (x, _y, _z, n) => n[0] < -0.99 && x < 1e-6),
      loads: [{ triangles: holeTriangles(m, 45, 15, 5), kg, dir: [1, 0, 0], kind: 'bearing' }],
    });
    const sNet = (kg * G_N_PER_KG) / ((30 - 10) * 5);
    const wp = r.weakPoint!;
    console.log(`lug: max ${r.maxStress.toFixed(3)} net ${sNet.toFixed(3)} at ${wp.map((v) => v.toFixed(1))}`);
    expect(Math.hypot(wp[0] - 45, wp[2] - 15)).toBeLessThan(5 + 3 * r.voxelSize);
    expect(r.maxStress).toBeGreaterThan(1.5 * sNet);
  });
});

describe('coarsely faceted holes', () => {
  for (const seg of [6, 8, 48]) {
    it(`selects the whole wall of a ${seg}-sided hole from one triangle`, () => {
      const m = boxWithHoleY(40, 10, 20, 20, 10, 4, seg);
      const wall = holeTriangles(m, 20, 10, 4);
      const { triangles, axis } = floodSelectHole(m, triangleAdjacency(m), wall[0]);
      expect(new Set(triangles)).toEqual(new Set(wall));
      expect(Math.abs(axis![1])).toBeGreaterThan(0.999);
    });
  }

  it('a flat face stays a flat face', () => {
    const m = boxWithHoleY(40, 10, 20, 20, 10, 4, 6);
    const top = selectTriangles(m, (_x, _y, z, n) => n[2] > 0.99 && z > 19);
    expect(new Set(floodSelectHole(m, triangleAdjacency(m), top[0]).triangles)).toEqual(new Set(top));
  });

  it('pin on a hexagonal hole works; a pin on a single facet does not produce NaN', () => {
    const m = boxWithHoleY(60, 5, 20, 50, 10, 4, 6);
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: false,
      fixed: selectTriangles(m, (x, _y, _z, n) => n[0] < -0.99 && x < 1e-6),
      supports: [{ type: 'pin', triangles: holeTriangles(m, 50, 10, 4) }],
      loads: [{ triangles: selectTriangles(m, (x, _y, z, n) => n[2] > 0.99 && Math.abs(x - 30) < 3 && z > 19), kg: 1 }],
    });
    expect(Number.isFinite(r.maxStress)).toBe(true);
    const one = fitPinAxis(m, [holeTriangles(m, 50, 10, 4)[0]]);
    expect(one.center.every(Number.isFinite)).toBe(true);
  });
});

describe('layer adhesion under shear, with self weight', () => {
  // square bar twisted about its axis, printed along the axis: the layer planes carry the torsion shear
  const a = 10, Lb = 60;
  const m = boxMesh([0, 0, 0], [Lb, a, a]);
  const r = runAnalysis({
    mesh: m, material: mat, mode: 'fast', selfWeight: true, fixed: facesWithNormal(m, 0, -1),
    loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 0, kind: 'torque', torqueNm: 0.5 }],
  });

  it('shear between the layers governs (interface shear strength = tensile / √3)', () => {
    const iso = evaluateScenario(r.data, { material: mat, limits: DEFAULT_LIMITS });
    const ev = evaluateScenario(r.data, { material: mat, limits: DEFAULT_LIMITS, printDir: [1, 0, 0] });
    expect(ev.governing).toBe('layer');
    // torsion: von Mises = √3 τ, layer = √3 τ ⇒ ratio of the safety factors = layer factor
    expect(relErr(ev.safetyFactor / iso.safetyFactor, mat.layer!)).toBeLessThan(0.05);
  });

  it('limit and recommended load factors are consistent with the safety factor (incl. self weight)', () => {
    for (const printDir of [undefined, [1, 0, 0] as [number, number, number], [0, 0, 1] as [number, number, number]]) {
      const ev = evaluateScenario(r.data, { material: mat, limits: DEFAULT_LIMITS, printDir });
      const atLimit = evaluateScenario(r.data, { material: mat, limits: DEFAULT_LIMITS, printDir, factor: ev.holdsFactor! });
      const atRec = evaluateScenario(r.data, { material: mat, limits: DEFAULT_LIMITS, printDir, factor: ev.recommendedFactor! });
      expect(atLimit.safetyFactor).toBeCloseTo(1, 6);
      expect(atRec.safetyFactor).toBeCloseTo(DEFAULT_LIMITS.green, 6);
    }
  });
});

describe('stiffness', () => {
  it('is only reported when all forces of a load case act in one direction', () => {
    const m = boxMesh([0, 0, 0], [60, 10, 10]);
    const run = (dir2: [number, number, number]) => runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: false, fixed: facesWithNormal(m, 0, -1),
      loads: [
        { triangles: facesWithNormal(m, 0, 1), kg: 1, dir: [0, 0, -1] },
        { triangles: facesWithNormal(m, 2, 1), kg: 1, dir: dir2 },
      ],
    });
    expect(evaluateScenario(run([0, 0, -1]).data, { material: mat, limits: DEFAULT_LIMITS }).stiffness).not.toBeNull();
    expect(evaluateScenario(run([0, 1, 0]).data, { material: mat, limits: DEFAULT_LIMITS }).stiffness).toBeNull();
  });
});
