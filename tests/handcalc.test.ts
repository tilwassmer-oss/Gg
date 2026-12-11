/**
 * Validation against hand calculations (Euler-Bernoulli/Timoshenko beam theory, bar in tension).
 * Mode "accurate" must be within 5 %, mode "fast" within 15 %.
 */
import { describe, expect, it } from 'vitest';
import { runAnalysis, type AnalysisResult, type Mode } from '../src/core/analysis';
import { DEFAULT_MATERIALS, densityToTonPerMm3, G_MM_S2, G_N_PER_KG } from '../src/core/materials';
import { beam, facesWithNormal, meanOver, relErr } from './helpers';

// PLA, E = 3500 MPa, nu = 0.35; von Mises (r = 1): the references below are von Mises / beam theory
const mat = { ...DEFAULT_MATERIALS[0], compression: 1 };
const E = mat.E;
const Gmod = E / (2 * (1 + mat.nu));
const KAPPA = 5 / 6;
const TOL: Record<Mode, number> = { accurate: 0.05, fast: 0.15 };

function report(name: string, mode: Mode, r: AnalysisResult, checks: Record<string, [number, number]>) {
  const parts = Object.entries(checks).map(([k, [v, ref]]) => `${k}: FE=${v.toPrecision(5)} ref=${ref.toPrecision(5)} err=${(relErr(v, ref) * 100).toFixed(2)}%`);
  console.log(`[${name} | ${mode}] voxels=${r.voxels} h=${r.voxelSize.toFixed(3)}mm it=${r.iterations} t=${r.seconds.toFixed(1)}s\n  ${parts.join('\n  ')}`);
  for (const [, [v, ref]] of Object.entries(checks)) expect(relErr(v, ref)).toBeLessThan(TOL[mode]);
}

/** Extent of the voxel body (used only to locate end faces / top fibre in the FE result). */
function voxelDims(r: AnalysisResult) {
  const { grid, level } = r.fe;
  const ext = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (let e = 0; e < level.nEl; e++) {
    const c = level.elCell[e];
    const i = c % grid.nx, j = Math.floor(c / grid.nx) % grid.ny, k = Math.floor(c / (grid.nx * grid.ny));
    ext[0] = Math.min(ext[0], i); ext[1] = Math.max(ext[1], i + 1);
    ext[2] = Math.min(ext[2], j); ext[3] = Math.max(ext[3], j + 1);
    ext[4] = Math.min(ext[4], k); ext[5] = Math.max(ext[5], k + 1);
  }
  const h = grid.h;
  return {
    x0: grid.origin[0] + ext[0] * h, x1: grid.origin[0] + ext[1] * h,
    b: (ext[3] - ext[2]) * h,
    z0: grid.origin[2] + ext[4] * h, z1: grid.origin[2] + ext[5] * h,
  };
}

/** Smallest value of `key` over evaluated (candidate) nodes; key returns null for nodes to skip. */
function firstEvaluated(r: AnalysisResult, key: (x: number, y: number, z: number) => number | null): number {
  const { coords, candidate } = r.fe;
  let best = Infinity;
  for (let n = 0; n < candidate.length; n++) {
    if (!candidate[n]) continue;
    const v = key(coords[n * 3], coords[n * 3 + 1], coords[n * 3 + 2]);
    if (v !== null && v < best) best = v;
  }
  return best;
}

/** Nodes on a section x = xs (closest grid plane), top fibre z = ztop */
function sectionX(r: AnalysisResult, xs: number) {
  const h = r.fe.grid.h, ox = r.fe.grid.origin[0];
  return ox + Math.round((xs - ox) / h) * h;
}

for (const mode of ['accurate', 'fast'] as Mode[]) {
  describe(`hand calculations (${mode})`, () => {
    it('1. cantilever with end load: deflection and bending stress', () => {
      const L = 100, b = 10, H = 10, kg = 1;
      const m = beam(L, b, H);
      const r = runAnalysis({
        mesh: m, material: mat, mode, selfWeight: false,
        fixed: facesWithNormal(m, 0, -1),
        loads: [{ triangles: facesWithNormal(m, 0, 1), kg, dir: [0, 0, -1] }],
      });
      const F = kg * G_N_PER_KG;
      const d = voxelDims(r);
      // hand calculation with the nominal (CAD) geometry
      const Lv = L, I = (b * H ** 3) / 12, A = b * H;
      const tipRef = (F * L ** 3) / (3 * E * I) + (F * L) / (KAPPA * Gmod * A);
      const tip = -meanOver(r.fe, r.fe.u, 3, 2, (x) => Math.abs(x - d.x1) < 1e-6);
      const checks: Record<string, [number, number]> = { tipDeflection: [tip, tipRef] };
      for (const frac of [0.25, 0.5, 0.75]) {
        const xs = sectionX(r, d.x0 + frac * Lv);
        const sRef = (F * (L - xs) * (H / 2)) / I;
        const s = meanOver(r.fe, r.fe.stress, 6, 0, (x, _y, z) => Math.abs(x - xs) < 1e-6 && Math.abs(z - d.z1) < 1e-6);
        checks[`bendingStress@${frac}L`] = [s, sRef];
      }
      // Reported maximum must match beam theory at the reported weak point
      const xw = r.weakPoint![0];
      checks.maxStressAtWeakPoint = [r.maxStress, (F * (L - xw) * (H / 2)) / I];
      // Reference independent of the FE weak point: F·(L − xe)·c/I at the clamp, shifted by the exclusion zone to
      // the first evaluated section xe of the top fibre. TOL as above: the clamp disturbs the fibre stress over
      // ≈ H/2 (Saint-Venant), which beam theory ignores.
      const xe = firstEvaluated(r, (x, _y, z) => (Math.abs(z - d.z1) < 1e-6 ? x : null)) - d.x0;
      checks.maxStressAtClamp = [r.maxStress, (F * (L - xe) * (H / 2)) / I];
      expect(r.maxStress).toBeLessThanOrEqual((F * L * (H / 2)) / I); // no clamp-edge singularity left
      expect(xw - d.x0).toBeLessThan(H / 2 + r.voxelSize); // the maximum is at the clamp, not elsewhere
      report('cantilever', mode, r, checks);
      // failure load is linear: holds = kg * allowable / sigma_max
      expect(relErr(r.holdsKg!, kg * r.allowable / r.maxStress)).toBeLessThan(1e-6);
    });

    it('2. bar in tension: sigma = F/A and elongation', () => {
      const L = 100, b = 10, H = 10, kg = 100;
      const m = beam(L, b, H);
      const r = runAnalysis({
        mesh: m, material: mat, mode, selfWeight: false,
        fixed: facesWithNormal(m, 0, -1),
        loads: [{ triangles: facesWithNormal(m, 0, 1), kg, dir: [1, 0, 0] }],
      });
      const F = kg * G_N_PER_KG;
      const d = voxelDims(r);
      const A = b * H, Lv = L;
      const xs = sectionX(r, d.x0 + Lv / 2);
      const s = meanOver(r.fe, r.fe.stress, 6, 0, (x) => Math.abs(x - xs) < 1e-6);
      const elong = meanOver(r.fe, r.fe.u, 3, 0, (x) => Math.abs(x - d.x1) < 1e-6);
      report('tension', mode, r, {
        stressMid: [s, F / A],
        elongation: [elong, (F * L) / (E * A)],
      });
    });

    it('3. cantilever under self weight', () => {
      const L = 200, b = 10, H = 10;
      const m = beam(L, b, H);
      const r = runAnalysis({
        mesh: m, material: mat, mode, selfWeight: true,
        fixed: facesWithNormal(m, 0, -1), loads: [],
      });
      const d = voxelDims(r);
      const Lv = L, A = b * H, I = (b * H ** 3) / 12;
      const q = densityToTonPerMm3(mat.density) * G_MM_S2 * A; // N/mm
      const tipRef = (q * L ** 4) / (8 * E * I) + (q * L ** 2) / (2 * KAPPA * Gmod * A);
      const tip = -meanOver(r.fe, r.fe.u, 3, 2, (x) => Math.abs(x - d.x1) < 1e-6);
      const xs = sectionX(r, d.x0 + Lv / 2);
      const sRef = ((q * (L - xs) ** 2) / 2) * (H / 2) / I;
      const s = meanOver(r.fe, r.fe.stress, 6, 0, (x, _y, z) => Math.abs(x - xs) < 1e-6 && Math.abs(z - d.z1) < 1e-6);
      report('self weight', mode, r, {
        tipDeflection: [tip, tipRef],
        bendingStress: [s, sRef],
        massG: [r.massG, mat.density * (L * b * H) / 1000],
      });
      expect(r.holdsKg).toBeNull();
    });
  });
}
