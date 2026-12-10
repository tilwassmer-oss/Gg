/** Geometry that is NOT aligned with the voxel grid (staircase surfaces). Mode "accurate", 5 %. */
import { expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS, G_N_PER_KG } from '../src/core/materials';
import { selectTriangles } from '../src/core/mesh';
import { beam, cylinderX, facesWithNormal, relErr, rotateZ } from './helpers';

const mat = DEFAULT_MATERIALS[0];

it('round rod in tension: sigma = F/(pi r^2), elongation', () => {
  const L = 80, R = 5, kg = 50;
  const m = cylinderX(L, R);
  const r = runAnalysis({
    mesh: m, material: mat, mode: 'accurate', selfWeight: false,
    fixed: facesWithNormal(m, 0, -1),
    loads: [{ triangles: facesWithNormal(m, 0, 1), kg, dir: [1, 0, 0] }],
  });
  const F = kg * G_N_PER_KG, A = Math.PI * R * R;
  // elongation: mean ux on nodes near x = L
  const { coords, u } = r.fe;
  let s = 0, c = 0, xmax = -Infinity;
  for (let n = 0; n < coords.length / 3; n++) xmax = Math.max(xmax, coords[n * 3]);
  for (let n = 0; n < coords.length / 3; n++) if (Math.abs(coords[n * 3] - xmax) < 1e-6) { s += u[n * 3]; c++; }
  const elong = s / c;
  // far-field stress at mid length
  let sm = 0, cm = 0;
  for (let n = 0; n < coords.length / 3; n++) if (Math.abs(coords[n * 3] - L / 2) < r.voxelSize / 2) { sm += r.fe.stress[n * 6]; cm++; }
  expect(relErr(sm / cm, F / A)).toBeLessThan(0.05);
  console.log(`rod: voxels=${r.voxels} midStress=${(sm / cm).toFixed(3)} maxStress=${r.maxStress.toFixed(3)} ref=${(F / A).toFixed(3)} elong=${elong.toFixed(5)} ref=${(F * L / (mat.E * A)).toFixed(5)}`);
  expect(relErr(elong, (F * L) / (mat.E * A))).toBeLessThan(0.05);
  expect(relErr(r.maxStress, F / A)).toBeLessThan(0.05);
});

it('cantilever rotated 30° about z: tip deflection and max stress', () => {
  const L = 100, b = 10, H = 10, kg = 1;
  const ang = Math.PI / 6;
  const m = rotateZ(beam(L, b, H), ang);
  const ax = [Math.cos(ang), Math.sin(ang)];
  const fixed = selectTriangles(m, (_x, _y, _z, n) => n[0] * ax[0] + n[1] * ax[1] < -0.99);
  const tipTris = selectTriangles(m, (_x, _y, _z, n) => n[0] * ax[0] + n[1] * ax[1] > 0.99);
  const r = runAnalysis({
    mesh: m, material: mat, mode: 'accurate', selfWeight: false,
    fixed, loads: [{ triangles: tipTris, kg, dir: [0, 0, -1] }],
  });
  const F = kg * G_N_PER_KG, I = (b * H ** 3) / 12, G = mat.E / (2 * (1 + mat.nu));
  const tipRef = (F * L ** 3) / (3 * mat.E * I) + (F * L) / ((5 / 6) * G * b * H);
  // tip: mean uz of nodes beyond 99 % of the length along the axis
  const { coords, u } = r.fe;
  let s = 0, c = 0;
  for (let n = 0; n < coords.length / 3; n++) {
    const xi = coords[n * 3] * ax[0] + coords[n * 3 + 1] * ax[1];
    if (xi > 0.99 * L) { s += u[n * 3 + 2]; c++; }
  }
  const tip = -s / c;
  const wp = r.weakPoint!;
  const xw = wp[0] * ax[0] + wp[1] * ax[1];
  const sRef = (F * (L - xw) * (H / 2)) / I;
  console.log(`rotated: voxels=${r.voxels} tip=${tip.toFixed(4)} ref=${tipRef.toFixed(4)} max=${r.maxStress.toFixed(3)} refAtWeak=${sRef.toFixed(3)} xw=${xw.toFixed(2)}`);
  expect(relErr(tip, tipRef)).toBeLessThan(0.05);
  expect(relErr(r.maxStress, sRef)).toBeLessThan(0.05);
  // independent of the FE weak point: F·(L − xe)·c/I with xe = first evaluated top-fibre position along the axis
  // (clamp shifted by the exclusion zone); same 5 % as above, the clamp disturbs the fibre stress over ≈ H/2
  let zt = -Infinity, xe = Infinity;
  for (let n = 0; n < coords.length / 3; n++) zt = Math.max(zt, coords[n * 3 + 2]);
  for (let n = 0; n < coords.length / 3; n++) {
    if (r.fe.candidate[n] && coords[n * 3 + 2] > zt - 1e-6) xe = Math.min(xe, coords[n * 3] * ax[0] + coords[n * 3 + 1] * ax[1]);
  }
  const sClamp = (F * (L - xe) * (H / 2)) / I;
  console.log(`rotated: xe=${xe.toFixed(2)} refAtClamp=${sClamp.toFixed(3)} FLc/I=${((F * L * H / 2) / I).toFixed(3)}`);
  expect(relErr(r.maxStress, sClamp)).toBeLessThan(0.05);
  expect(r.maxStress).toBeLessThanOrEqual((F * L * (H / 2)) / I);
  expect(xw).toBeLessThan(H / 2 + r.voxelSize);
});
