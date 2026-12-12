/**
 * Generative design v2, phase 3 (mode B): Raghava gradient, gradient of the stress p-norm through the density
 * pipeline (finite differences), and an L-bracket optimised for least material under a stress limit.
 */
import { describe, expect, it } from 'vitest';
import { buildHierarchy, buildLevel, solvePCG, reweightHierarchy, type Level } from '../src/core/fem';
import { buildHex8 } from '../src/core/hex8';
import { compliances, makeChain, optimizeTopology } from '../src/core/topopt';
import { centreStress, raghava, stressPNorm, type StressSpec } from '../src/core/gd/stress';
import { TAG_DESIGN, TAG_KEEP, TAG_VOID } from '../src/core/gd/pipeline';
import { equivalentStress } from '../src/core/tensor';

/** cantilever nx × ny × nz (h = 1, E = 1): face x = 0 fixed, line load −y at x = nx, y = 0 (as in gd.test.ts) */
function cantilever(nx: number, ny: number, nz: number) {
  const K1 = buildHex8(0.3).K;
  const L0 = buildLevel(nx, ny, nz, 1, new Float64Array(nx * ny * nz).fill(1), K1, 1, true);
  const gx = nx + 1, gy = ny + 1;
  const f = new Float64Array(L0.nNodes * 3);
  for (let n = 0; n < L0.nNodes; n++) {
    const g = L0.nodeGrid[n], i = g % gx, j = Math.floor(g / gx) % gy;
    if (i === 0) L0.fixed.fill(1, n * 3, n * 3 + 3);
    if (i === nx && j === 0) f[n * 3 + 1] = -1;
  }
  const levels: Level[] = buildHierarchy(L0, K1, 1);
  return { levels, L0, f, grid: { nx, ny, nz, h: 1, origin: [0, 0, 0] as [number, number, number] } };
}

function lbracket(N: number, nz: number) {
  /** L-bracket N × N with the upper right (0.6 N)² removed; top edge clamped, load down at the right tip */
  const c = Math.round(0.4 * N);
  const nx = N, ny = N;
  const fill = new Float64Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) fill[i + nx * (j + ny * k)] = i >= c && j >= c ? 0 : 1;
  const hx = buildHex8(0.3);
  const L0 = buildLevel(nx, ny, nz, 1, fill, hx.K, 1, true);
  const f = new Float64Array(L0.nNodes * 3);
  const gx = nx + 1, gy = ny + 1;
  let nl = 0;
  for (let n = 0; n < L0.nNodes; n++) {
    const g = L0.nodeGrid[n], i = g % gx, j = Math.floor(g / gx) % gy;
    if (j === ny && i <= c) L0.fixed.fill(1, n * 3, n * 3 + 3);
    if (i === nx && j <= Math.max(1, Math.round(0.04 * N)) ) nl++;
  }
  for (let n = 0; n < L0.nNodes; n++) {
    const g = L0.nodeGrid[n], i = g % gx, j = Math.floor(g / gx) % gy;
    if (i === nx && j <= Math.max(1, Math.round(0.04 * N))) f[n * 3 + 1] = -1 / nl;
  }
  const levels: Level[] = buildHierarchy(L0, hx.K, 1);
  return { levels, L0, f, hx, c, grid: { nx, ny, nz, h: 1, origin: [0, 0, 0] as [number, number, number] } };
}

describe('GD v2 mode B: Raghava criterion', () => {
  it('matches the analysis criterion and its gradient matches finite differences', () => {
    const s = [12, -5, 3, 4, -2, 1.5];
    for (const r of [1, 1.3, 2]) {
      const gr = new Float64Array(6);
      const v = raghava(s, r, gr);
      expect(v).toBeCloseTo(equivalentStress(s, 0, r), 10);
      for (let i = 0; i < 6; i++) {
        const p = [...s], m = [...s];
        p[i] += 1e-6; m[i] -= 1e-6;
        expect(gr[i]).toBeCloseTo((raghava(p, r) - raghava(m, r)) / 2e-6, 5);
      }
    }
  });
});

describe('GD v2 mode B: gradient of the stress p-norm (finite differences)', () => {
  const { levels, L0, f, grid } = cantilever(6, 3, 3);
  const n = L0.nEl;
  const tags = new Uint8Array(n).fill(TAG_DESIGN);
  tags[0] = TAG_KEEP; tags[n - 1] = TAG_VOID;
  const base = Float64Array.from(L0.elW!);
  const set = Int32Array.from([...Array(n).keys()].filter((e) => tags[e] === TAG_DESIGN));
  const spec: StressSpec = { S: buildHex8(0.3).Scenter, E: 1, h: 1, allow: 1, ratio: 1.3 };
  const x = new Float64Array(n);
  for (let e = 0; e < n; e++) x[e] = 0.3 + 0.4 * ((e * 7919) % 13) / 13;
  // a second load case (pushing along x at the free end) to cover the sum over cases
  const f2 = new Float64Array(f.length);
  for (let i = 0; i < f.length; i += 3) if (f[i + 1] !== 0) f2[i] = 0.7;

  it('p-norm (P = 8, q = 0.5) through Gaussian filter + projection + tags, two load cases', () => {
    const { chain } = makeChain(grid, L0.elCell, tags, { filter: 'gauss', rMin: 2.5, projection: true, beta: 4 });
    const pn = (xx: Float64Array) => {
      const rho = chain.forward(xx);
      const us: (Float64Array | undefined)[] = [undefined, undefined];
      compliances(levels, base, [f, f2], rho, 3, us, 1e-12);
      return stressPNorm(levels, us as Float64Array[], rho, set, spec, base, 3, 1e-6, [undefined, undefined], 1e-12);
    };
    const r0 = pn(x);
    const gx = new Float64Array(n);
    chain.backward(r0.dpn, gx);
    const step = 1e-6;
    let err = 0, scale = 0;
    for (let e = 0; e < n; e++) {
      const xp = Float64Array.from(x), xm = Float64Array.from(x);
      xp[e] += step; xm[e] -= step;
      const fd = (pn(xp).pn - pn(xm).pn) / (2 * step);
      err = Math.max(err, Math.abs(fd - gx[e])); scale = Math.max(scale, Math.abs(fd));
    }
    expect(err / scale).toBeLessThan(1e-4);
  });
});

describe('GD v2 mode B: L-bracket, least material for SF 2', () => {
  it('holds the stress limit (binary check SF ≥ 1.9) and backs the re-entrant corner with material', () => {
    const N = 30;
    const { levels, L0, f, hx, c, grid } = lbracket(N, 2);
    const n = L0.nEl;
    const keep = new Uint8Array(L0.nNodes);
    for (let i = 0; i < f.length; i++) if (f[i] !== 0 || L0.fixed[i]) keep[(i / 3) | 0] = 1;
    const tags = new Uint8Array(n).fill(TAG_DESIGN);
    for (let e = 0; e < n; e++) for (let a = 0; a < 8; a++) if (keep[L0.elNodes[e * 8 + a]]) tags[e] = TAG_KEEP;
    const spec0: StressSpec = { S: hx.Scenter, E: 1, h: 1, allow: 1, ratio: 1 };
    const s0 = centreStress(L0, solvePCG(levels, f, { tol: 1e-8 }).u, spec0);
    let m0 = 0;
    for (let e = 0; e < n; e++) if (tags[e] === TAG_DESIGN) m0 = Math.max(m0, s0[e]);
    // allowable stress: the full part has SF 3
    const spec = { ...spec0, allow: 3 * m0 };
    // as in the app: no stress limit in a band of 2 voxels around the clamp and the small load patch (singular)
    const gx = N + 1, gy = N + 1, near = new Uint8Array(gx * gy * 3);
    for (let nd = 0; nd < L0.nNodes; nd++) {
      if (!keep[nd]) continue;
      const g = L0.nodeGrid[nd], i = g % gx, j = Math.floor(g / gx) % gy;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const a = i + di, b = j + dj;
        if (a >= 0 && b >= 0 && a < gx && b < gy) near[a + gx * b] = 1;
      }
    }
    const stressMask = new Uint8Array(n);
    for (let e = 0; e < n; e++) {
      let ok = 1;
      for (let a = 0; a < 8; a++) { const g = L0.nodeGrid[L0.elNodes[e * 8 + a]] % (gx * gy); if (near[g]) ok = 0; }
      stressMask[e] = ok;
    }
    const r = optimizeTopology({ levels, grid, forces: [f], elVol: new Float64Array(n).fill(1), keepNodes: keep, tags, stress: spec, stressMask },
      { mode: 'light', sfTarget: 2, volume: 0.5, rMin: 2.5, maxIter: 150 });
    expect(r.mode).toBe('light');
    expect(r.volume).toBeLessThan(0.5);
    expect(r.sfModel!).toBeGreaterThan(1.9);
    // check: binary design (ρ ≥ 0.5 solid), full stiffness
    for (let e = 0; e < n; e++) L0.elW![e] *= r.rho[e] >= 0.5 ? 1 : 1e-6;
    reweightHierarchy(levels);
    const s = centreStress(L0, solvePCG(levels, f, { tol: 1e-8 }).u, spec);
    let mx = 0;
    for (let e = 0; e < n; e++) if (stressMask[e] && r.rho[e] >= 0.5) mx = Math.max(mx, s[e]);
    expect(spec.allow / mx).toBeGreaterThanOrEqual(1.9);
    // the inside of the corner is filled (a fillet), not a thin sharp frame
    let solid = 0, cnt = 0;
    for (let e = 0; e < n; e++) {
      const cell = L0.elCell[e], i = cell % N, j = Math.floor(cell / N) % N;
      if (i >= c - 3 && i < c && j >= c - 3 && j < c) { cnt++; if (r.rho[e] >= 0.5) solid++; }
    }
    expect(solid / cnt).toBeGreaterThan(0.5);
  }, 120000);
});
