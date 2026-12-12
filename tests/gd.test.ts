/**
 * Generative design v2, phase 1: gradients of the density pipeline and the compliance (finite differences),
 * comparison with a port of top3d (Liu & Tovar 2014) and the element tags.
 */
import { describe, expect, it } from 'vitest';
import { buildHierarchy, buildLevel, type Level } from '../src/core/fem';
import { buildHex8 } from '../src/core/hex8';
import { compliances, makeChain, optimizeTopology } from '../src/core/topopt';
import { ConeFilter, TAG_DESIGN, TAG_KEEP, TAG_VOID } from '../src/core/gd/pipeline';

/** cantilever nx × ny × nz (h = 1, E = 1): face x = 0 fixed, line load −y at x = nx, y = 0 (as top3d) */
export function cantilever(nx: number, ny: number, nz: number, fill?: Float64Array) {
  const K1 = buildHex8(0.3).K;
  const L0 = buildLevel(nx, ny, nz, 1, fill ?? new Float64Array(nx * ny * nz).fill(1), K1, 1, true);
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

describe('GD v2: gradients (finite differences)', () => {
  const { levels, L0, f, grid } = cantilever(6, 3, 3);
  const n = L0.nEl;
  const tags = new Uint8Array(n).fill(TAG_DESIGN);
  tags[0] = TAG_KEEP; tags[n - 1] = TAG_VOID;
  const base = Float64Array.from(L0.elW!);
  const elVol = new Float64Array(n).fill(1);
  // a non-uniform design, away from the bounds
  const x = new Float64Array(n);
  for (let e = 0; e < n; e++) x[e] = 0.3 + 0.4 * ((e * 7919) % 13) / 13;

  for (const filter of ['gauss', 'cone'] as const) {
    it(`compliance and volume through ${filter} filter + projection + tags`, () => {
      const { chain } = makeChain(grid, L0.elCell, tags, { filter, rMin: 2.5, projection: true, beta: 4 });
      const us: (Float64Array | undefined)[] = [undefined];
      const comp = (xx: Float64Array) => compliances(levels, base, [f], chain.forward(xx), 3, us, 1e-12).c[0];
      const vol = (xx: Float64Array) => { const r = chain.forward(xx); let s = 0; for (let e = 0; e < n; e++) s += elVol[e] * r[e]; return s; };
      const s = compliances(levels, base, [f], chain.forward(x), 3, us, 1e-12);
      const gc = new Float64Array(n), gv = new Float64Array(n);
      chain.backward(s.dc[0], gc);
      chain.backward(elVol, gv);
      const step = 1e-6;
      let errC = 0, errV = 0, scaleC = 0, scaleV = 0;
      for (let e = 0; e < n; e++) {
        const xp = Float64Array.from(x), xm = Float64Array.from(x);
        xp[e] += step; xm[e] -= step;
        const fdC = (comp(xp) - comp(xm)) / (2 * step), fdV = (vol(xp) - vol(xm)) / (2 * step);
        errC = Math.max(errC, Math.abs(fdC - gc[e])); scaleC = Math.max(scaleC, Math.abs(fdC));
        errV = Math.max(errV, Math.abs(fdV - gv[e])); scaleV = Math.max(scaleV, Math.abs(fdV));
      }
      expect(errC / scaleC).toBeLessThan(1e-4);
      expect(errV / scaleV).toBeLessThan(1e-4);
    });
  }
});

/**
 * Port of top3d (Liu & Tovar 2014, density filter ft = 2): cone filter H, OC with bisection, Emin = 1e-9,
 * change ≤ 0.01. The linear solve uses the same element matrix and solver as the analysis (the element of top3d
 * differs from ours, so only the optimisation algorithm is compared).
 */
export function top3d(nx: number, ny: number, nz: number, volfrac: number, rmin: number, penal: number) {
  const { levels, L0, f } = cantilever(nx, ny, nz);
  const n = L0.nEl, Emin = 1e-9;
  const H = new ConeFilter(nx, ny, nz, L0.elCell, rmin);
  const one = new Float64Array(n).fill(1), Hs = new Float64Array(n);
  H.forward(one, Hs); // the stage normalises; Hs = 1 then. Use the stage directly as H·x/Hs.
  let x = new Float64Array(n).fill(volfrac);
  const xPhys = Float64Array.from(x);
  const us: (Float64Array | undefined)[] = [undefined];
  const ones = new Float64Array(n).fill(1);
  let c = 0, change = 1, loop = 0;
  while (change > 0.01 && loop < 300) {
    loop++;
    const s = compliances(levels, ones, [f], xPhys, penal, us, 1e-8);
    c = s.c[0];
    // compliances() uses Emin = 1e-6; top3d 1e-9 – the difference in c is below 1e-5 here
    const dc = new Float64Array(n), dv = new Float64Array(n);
    H.backward(s.dc[0], dc);
    H.backward(ones, dv);
    let l1 = 0, l2 = 1e9;
    const xnew = new Float64Array(n);
    while ((l2 - l1) / (l1 + l2) > 1e-3) {
      const lmid = 0.5 * (l2 + l1);
      for (let e = 0; e < n; e++) {
        const be = x[e] * Math.sqrt(-dc[e] / dv[e] / lmid);
        xnew[e] = Math.max(0, Math.max(x[e] - 0.2, Math.min(1, Math.min(x[e] + 0.2, be))));
      }
      H.forward(xnew, xPhys);
      let sum = 0; for (let e = 0; e < n; e++) sum += xPhys[e];
      if (sum > volfrac * n) l1 = lmid; else l2 = lmid;
    }
    change = 0;
    for (let e = 0; e < n; e++) change = Math.max(change, Math.abs(xnew[e] - x[e]));
    x = xnew;
  }
  void Emin;
  const s = compliances(levels, ones, [f], xPhys, penal, us, 1e-8);
  c = s.c[0];
  // leave the hierarchy at the full part
  L0.elW!.fill(1);
  return { c, loop, xPhys };
}

describe('GD v2: comparison with top3d (cantilever 60 × 20 × 4, V_f 0.3, r_min 1.5)', () => {
  const ref = top3d(60, 20, 4, 0.3, 1.5, 3);
  const run = (opt: Parameters<typeof optimizeTopology>[1]) => {
    const { levels, L0, f, grid } = cantilever(60, 20, 4);
    const t = performance.now();
    const r = optimizeTopology({
      levels, grid, forces: [f], elVol: new Float64Array(L0.nEl).fill(1), keepNodes: new Uint8Array(L0.nNodes),
      tags: new Uint8Array(L0.nEl).fill(TAG_DESIGN),
    }, opt);
    console.log(`top3d c=${ref.c.toFixed(3)} (${ref.loop} it) | ${JSON.stringify(opt)}: c=${r.compliance.toFixed(3)} it=${r.iterations} v=${r.volume.toFixed(4)} ${((performance.now() - t) / 1000).toFixed(1)} s`);
    return r;
  };

  it('compat mode (cone filter, OC, no projection) within 5 %', () => {
    const r = run({ volume: 0.3, rMin: 1.5, filter: 'cone', optimizer: 'oc', projection: false, maxIter: 300 });
    expect(Math.abs(r.volume - 0.3)).toBeLessThan(0.005);
    expect(Math.abs(r.compliance / ref.c - 1)).toBeLessThan(0.05);
  }, 300_000);

  // top3d ends with ~35 % grey elements, which SIMP penalises; the projected design is black and white and therefore
  // stiffer (measured: 0.74 × the compliance of top3d). Checked: not softer by more than 10 %, same layout.
  it('MMA + Gaussian filter + Heaviside: not softer than top3d (≤ +10 %), same layout, nearly black and white', () => {
    const r = run({ volume: 0.3, rMin: 1.5 });
    expect(Math.abs(r.volume - 0.3)).toBeLessThan(0.005);
    expect(r.compliance / ref.c).toBeLessThan(1.1);
    let same = 0;
    for (let e = 0; e < r.rho.length; e++) if ((r.rho[e] >= 0.5) === (ref.xPhys[e] >= 0.5)) same++;
    console.log(`same solid/void: ${(same / r.rho.length).toFixed(3)}`);
    expect(same / r.rho.length).toBeGreaterThan(0.8);
    let gray = 0;
    for (const v of r.rho) if (v > 0.1 && v < 0.9) gray++;
    expect(gray / r.rho.length).toBeLessThan(0.05);
  }, 600_000);
});

describe('GD v2: tags', () => {
  it('keeps tag 2 solid and tag 3 empty in the physical density', () => {
    const { levels, L0, f, grid } = cantilever(24, 8, 2);
    const tags = new Uint8Array(L0.nEl).fill(TAG_DESIGN);
    for (let e = 0; e < L0.nEl; e++) {
      const c = L0.elCell[e], i = c % 24, j = Math.floor(c / 24) % 8;
      if (i < 2 || (i >= 22 && j < 2)) tags[e] = TAG_KEEP;
      else if (i >= 10 && i < 14 && j >= 3 && j < 6) tags[e] = TAG_VOID;
    }
    const r = optimizeTopology({
      levels, grid, forces: [f], elVol: new Float64Array(L0.nEl).fill(1), keepNodes: new Uint8Array(L0.nNodes), tags,
    }, { volume: 0.4, maxIter: 60 });
    for (let e = 0; e < L0.nEl; e++) {
      if (tags[e] === TAG_KEEP) expect(r.rho[e]).toBe(1);
      if (tags[e] === TAG_VOID) expect(r.rho[e]).toBe(0);
    }
    expect(Math.abs(r.volume - 0.4)).toBeLessThan(0.01);
  }, 120_000);
});
