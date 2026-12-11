/** Fields, colours, deformed shape, section planes and probes of a result for the current scenario. */
import type { Limits } from '../core/evaluate';
import type { Vec3 } from '../core/mesh';
import { equivalentStress, layerEquivalent, principal3, vonMises6 } from '../core/tensor';
import { dispAt, evaluationNodes, stressAt, type Factors, type RefineData, type ResultData } from '../core/whatif';

export type Field =
  | 'vm' | 'tc' | 's1' | 's3' | 'sx' | 'sy' | 'sz' | 'strain' | 'layer'
  | 'disp' | 'ux' | 'uy' | 'uz'
  | 'util' | 'peeq';
export type Axis = 0 | 1 | 2;

/** Fields offered in essential mode. */
export const BASIC_FIELDS: Field[] = ['vm', 'util', 'tc', 'disp', 'peeq'];
export const ADVANCED_FIELDS: Field[] = ['util', 'vm', 'tc', 's1', 's3', 'sx', 'sy', 'sz', 'strain', 'layer', 'peeq', 'disp', 'ux', 'uy', 'uz'];

/** Signed fields get a symmetric, diverging colour scale. */
export const SIGNED: Record<Field, boolean> = {
  vm: false, tc: true, s1: true, s3: true, sx: true, sy: true, sz: true, strain: true, layer: false,
  disp: false, ux: true, uy: true, uz: true, util: false, peeq: false,
};
export const UNIT: Record<Field, string> = {
  vm: 'MPa', tc: 'MPa', s1: 'MPa', s3: 'MPa', sx: 'MPa', sy: 'MPa', sz: 'MPa', strain: '%', layer: 'MPa',
  disp: 'mm', ux: 'mm', uy: 'mm', uz: 'mm', util: '%', peeq: '%',
};
/** Fields with a fixed colour scale (not scaled to the result). */
export const FIXED_RANGE: Partial<Record<Field, [number, number]>> = { util: [0, 100] };

export interface FieldContext {
  E: number;
  nu: number;
  allowable: number;
  layerAllowable: number | null;
  printDir: Vec3 | null;
  /** compressive / tensile strength ratio (absent: 1, von Mises) */
  compression?: number;
  /** contexts of the bodies with their own material (part index i + 1), review D2.4 */
  parts?: FieldContext[];
}

/** Context for part index k (0 = main material). */
export function ctxFor(c: FieldContext, k: number | undefined): FieldContext {
  return k && c.parts ? c.parts[k - 1] ?? c : c;
}

/** Scalar value of a field from stress tensor s (6), displacement u (3) and equivalent plastic strain p. */
export function fieldValue(field: Field, s: Float64Array, u: Float64Array, c: FieldContext, p = 0): number {
  switch (field) {
    case 'peeq': return p * 100;
    case 'vm': return vonMises6(s);
    case 'tc': {
      // tension / compression: the principal stress with the larger magnitude, signed
      const p = principal3(s);
      return Math.abs(p[0]) >= Math.abs(p[2]) ? p[0] : p[2];
    }
    case 's1': return principal3(s)[0];
    case 's3': return principal3(s)[2];
    case 'sx': return s[0];
    case 'sy': return s[1];
    case 'sz': return s[2];
    case 'strain': {
      // max principal strain in %
      const tr = s[0] + s[1] + s[2];
      const a = (1 + c.nu) / c.E, b = (c.nu / c.E) * tr;
      const e = [a * s[0] - b, a * s[1] - b, a * s[2] - b, a * s[3], a * s[4], a * s[5]];
      return principal3(e)[0] * 100;
    }
    case 'layer': return c.printDir ? layerEquivalent(s, 0, c.printDir) : 0;
    case 'disp': return Math.hypot(u[0], u[1], u[2]);
    case 'ux': return u[0];
    case 'uy': return u[1];
    case 'uz': return u[2];
    case 'util': return utilization(s, c) * 100;
  }
}

/** Stress / allowable stress, the larger of the strength criterion (tensor.equivalentStress) and the layer criterion (1 = at the allowable). */
export function utilization(s: Float64Array, c: FieldContext): number {
  let util = equivalentStress(s, 0, c.compression ?? 1) / c.allowable;
  if (c.printDir && c.layerAllowable) util = Math.max(util, layerEquivalent(s, 0, c.printDir) / c.layerAllowable);
  return util;
}

export function localSafety(s: Float64Array, c: FieldContext): number {
  const util = utilization(s, c);
  return util > 0 ? 1 / util : Infinity;
}

type RGB = [number, number, number];
/** Least loaded = dark blue … most loaded = red; the top 6 % of the range is fully red, so the weak point always is. */
export const STOPS: [number, RGB][] = [
  [0.0, [0.06, 0.13, 0.45]],
  [0.18, [0.13, 0.36, 0.86]],
  [0.38, [0.1, 0.7, 0.85]],
  [0.55, [0.2, 0.75, 0.3]],
  [0.72, [0.98, 0.8, 0.1]],
  [0.84, [0.96, 0.5, 0.1]],
  [0.94, [0.86, 0.13, 0.13]],
  [1.0, [0.86, 0.13, 0.13]],
];
export const DIVERGING: [number, RGB][] = [
  [0.0, [0.06, 0.13, 0.45]],
  [0.25, [0.2, 0.42, 0.88]],
  [0.5, [0.93, 0.93, 0.93]],
  [0.75, [0.96, 0.45, 0.3]],
  [1.0, [0.86, 0.13, 0.13]],
];
/** Utilisation 0 … 100 %: red only from 100 % (at or above the allowable stress). */
export const UTIL_STOPS: [number, RGB][] = [
  [0.0, [0.06, 0.13, 0.45]],
  [0.2, [0.13, 0.36, 0.86]],
  [0.4, [0.1, 0.7, 0.85]],
  [0.6, [0.2, 0.75, 0.3]],
  [0.8, [0.98, 0.8, 0.1]],
  [0.97, [0.96, 0.5, 0.1]],
  [1.0, [0.86, 0.13, 0.13]],
];
/** CSS gradient of a colour ramp. */
export function rampCss(stops: [number, RGB][]): string {
  const c = (v: RGB) => `rgb(${v.map((x) => Math.round(x * 255)).join(',')})`;
  return `linear-gradient(90deg, ${stops.map(([t, v]) => `${c(v)} ${(t * 100).toFixed(0)}%`).join(', ')})`;
}

function interp(stops: [number, RGB][], t: number, out: Float32Array, o: number): void {
  const x = t > 0 ? (t < 1 ? t : 1) : 0;
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i];
      const f = (x - a) / (b - a);
      for (let k = 0; k < 3; k++) out[o + k] = ca[k] + f * (cb[k] - ca[k]);
      return;
    }
  }
}

export interface ColorScale {
  field: Field;
  min: number;
  max: number;
  limits: Limits;
}

export function colorize(sc: ColorScale, v: number, out: Float32Array, o: number): void {
  const t = sc.max > sc.min ? (v - sc.min) / (sc.max - sc.min) : 0;
  interp(sc.field === 'util' ? UTIL_STOPS : SIGNED[sc.field] ? DIVERGING : STOPS, t, out, o);
}

export interface FieldSource {
  sG: Float32Array;
  uG: Float32Array;
  sL: Float32Array;
  uL: Float32Array;
}

export function nodeSource(d: ResultData, ci: number): FieldSource {
  return { sG: d.nodes.sG, uG: d.nodes.uG, sL: d.nodes.cases[ci].sL, uL: d.nodes.cases[ci].uL };
}
export function displaySource(d: ResultData, ci: number): FieldSource {
  return { sG: d.display.sG, uG: d.display.uG, sL: d.display.cases[ci].sL, uL: d.display.cases[ci].uL };
}

/**
 * Automatic colour range (min … max) over the evaluated nodes, so that it ends at the reported maxima (weak point,
 * max displacement); excluded spots (clamp rims, point-load indentation) are shown grey or clipped.
 */
export function autoRange(d: ResultData, ci: number, field: Field, f: Factors, c: FieldContext): [number, number] {
  const fixed = FIXED_RANGE[field];
  if (fixed) return fixed;
  const s = new Float64Array(6), u = new Float64Array(3);
  let lo = Infinity, hi = -Infinity;
  for (const src of evaluationNodes(d, ci))
    for (let i = 0; i < src.use.length; i++) {
      if (!src.use[i]) continue;
      stressAt(src.sG, src.sL, i, f, s);
      dispAt(src.uG, src.uL, i, f, u);
      const v = fieldValue(field, s, u, ctxFor(c, src.part?.[i]), src.peeq?.[i]);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  if (!Number.isFinite(lo)) return [0, 1];
  if (SIGNED[field]) {
    const m = Math.max(-lo, hi, 0) || 1;
    return [-m, m];
  }
  // from the least to the most loaded evaluated spot (the weak point), so both ends of the scale are used
  return hi > lo ? [lo, hi] : [lo, lo + (Math.abs(lo) || 1)];
}

/**
 * Display vertices in a region excluded from the evaluation (singular clamp rims, small load patches): 1 where the
 * nearest existing FE node of the vertex's voxel is no evaluation candidate.
 */
export function displayExcluded(d: ResultData, lookup: Int32Array): Uint8Array {
  const { nx, ny, nz, h, origin } = d.grid;
  const gx = nx + 1, gy = ny + 1;
  const p = d.display.positions;
  const n = p.length / 3;
  const out = new Uint8Array(n);
  for (let v = 0; v < n; v++) {
    const f = [0, 1, 2].map((k) => (p[v * 3 + k] - origin[k]) / h);
    let best = -1, bd = Infinity;
    for (let a = 0; a < 8; a++) {
      const i = Math.floor(f[0]) + (a & 1), j = Math.floor(f[1]) + ((a >> 1) & 1), k = Math.floor(f[2]) + (a >> 2);
      if (i < 0 || j < 0 || k < 0 || i > nx || j > ny || k > nz) continue;
      const node = lookup[i + gx * (j + gy * k)];
      if (node < 0) continue;
      const dd = (i - f[0]) ** 2 + (j - f[1]) ** 2 + (k - f[2]) ** 2;
      if (dd < bd) { bd = dd; best = node; }
    }
    if (best >= 0 && !d.nodes.candidate[best]) out[v] = 1;
  }
  return out;
}

/** Colour of regions that are not evaluated. */
export const EXCLUDED_RGB: RGB = [0.62, 0.64, 0.68];

/** Vertex colours and displacement vectors of the display surface (excluded regions grey, if given). */
export function surfaceView(
  d: ResultData, ci: number, f: Factors, c: FieldContext, sc: ColorScale, excluded?: Uint8Array,
): { colors: Float32Array; disp: Float32Array } {
  const src = displaySource(d, ci);
  const n = d.display.positions.length / 3;
  const colors = new Float32Array(n * 3);
  const disp = new Float32Array(n * 3);
  const s = new Float64Array(6), u = new Float64Array(3);
  for (let i = 0; i < n; i++) {
    stressAt(src.sG, src.sL, i, f, s);
    dispAt(src.uG, src.uL, i, f, u);
    disp[i * 3] = u[0]; disp[i * 3 + 1] = u[1]; disp[i * 3 + 2] = u[2];
    if (excluded?.[i] && sc.field !== 'disp' && sc.field !== 'ux' && sc.field !== 'uy' && sc.field !== 'uz') colors.set(EXCLUDED_RGB, i * 3);
    else colorize(sc, fieldValue(sc.field, s, u, ctxFor(c, d.display.part?.[i]), d.display.peeq?.[i]), colors, i * 3);
  }
  return { colors, disp };
}

const refineCache = new WeakMap<object, { at: (g: number[]) => number }>();
/** Fine node at integer fine-grid coordinates relative to the refined box (-1 = none). */
function refineLookup(r: RefineData): { at: (g: number[]) => number } {
  let l = refineCache.get(r.nodes.pos);
  if (l) return l;
  const P = r.nodes.pos;
  const n = [0, 1, 2].map((x) => Math.round((r.hi[x] - r.lo[x]) / r.h) + 1);
  const map = new Int32Array(n[0] * n[1] * n[2]).fill(-1);
  for (let q = 0; q < P.length / 3; q++) {
    const g = [0, 1, 2].map((x) => Math.round((P[q * 3 + x] - r.lo[x]) / r.h));
    if (g.every((v, x) => v >= 0 && v < n[x])) map[g[0] + n[0] * (g[1] + n[1] * g[2])] = q;
  }
  l = { at: (g) => (g.every((v, x) => v >= 0 && v < n[x]) ? map[g[0] + n[0] * (g[1] + n[1] * g[2])] : -1) };
  refineCache.set(r.nodes.pos, l);
  return l;
}

/** Map from grid node index to FE node index (-1 = none). */
export function nodeLookup(d: ResultData): Int32Array {
  const { nx, ny, nz } = d.grid;
  const map = new Int32Array((nx + 1) * (ny + 1) * (nz + 1)).fill(-1);
  const g = d.nodes.grid;
  for (let n = 0; n < g.length; n++) map[g[n]] = n;
  return map;
}

export interface Section {
  /** triangles, 9 floats each */
  positions: Float32Array;
  colors: Float32Array;
}

/**
 * Cut through the voxel model perpendicular to `axis` at coordinate `at`: one quad per voxel that the
 * plane passes through, with node values interpolated linearly between the two voxel layers.
 */
export function sectionView(
  d: ResultData, lookup: Int32Array, axis: Axis, at: number, ci: number, f: Factors, c: FieldContext, sc: ColorScale,
): Section {
  const { nx, ny, nz, h, origin, occ } = d.grid;
  const dims = [nx, ny, nz];
  const rel = (at - origin[axis]) / h;
  const k = Math.floor(rel);
  if (k < 0 || k >= dims[axis]) return { positions: new Float32Array(0), colors: new Float32Array(0) };
  const t = rel - k;
  const a1 = ((axis + 1) % 3) as Axis, a2 = ((axis + 2) % 3) as Axis;
  const gx = nx + 1, gy = ny + 1;
  const gIdx = (q: number[]) => q[0] + gx * (q[1] + gy * q[2]);
  const src = nodeSource(d, ci);
  const s0 = new Float64Array(6), s1 = new Float64Array(6), u0 = new Float64Array(3), u1 = new Float64Array(3);
  const cache = new Map<number, number | null>();
  const fine = d.refine ? refineLookup(d.refine) : null;
  const corner = (uu: number, vv: number): number | null => {
    const key = uu + (dims[a1] + 1) * vv;
    if (cache.has(key)) return cache.get(key)!;
    const q = [0, 0, 0];
    q[axis] = k; q[a1] = uu; q[a2] = vv;
    const n0 = lookup[gIdx(q)];
    q[axis] = k + 1;
    const n1 = lookup[gIdx(q)];
    let val: number | null = null;
    // inside the refined box the fine solution (two fine layers around the plane)
    if (fine) {
      const p: Vec3 = [0, 0, 0];
      p[axis] = at; p[a1] = origin[a1] + uu * h; p[a2] = origin[a2] + vv * h;
      const r = d.refine!;
      if ([0, 1, 2].every((x) => p[x] >= r.lo[x] - 1e-6 && p[x] <= r.hi[x] + 1e-6)) {
        const fi = (p[axis] - r.lo[axis]) / r.h, fk = Math.floor(fi), ft = fi - fk;
        const pick = (layer: number) => {
          const g = [0, 0, 0];
          g[axis] = layer; g[a1] = Math.round((p[a1] - r.lo[a1]) / r.h); g[a2] = Math.round((p[a2] - r.lo[a2]) / r.h);
          return fine.at(g);
        };
        const m0 = pick(fk), m1 = ft > 1e-9 ? pick(fk + 1) : m0;
        if (m0 >= 0 && m1 >= 0) {
          const R = r.nodes;
          stressAt(R.sG, R.cases[ci].sL, m0, f, s0); stressAt(R.sG, R.cases[ci].sL, m1, f, s1);
          dispAt(R.uG, R.cases[ci].uL, m0, f, u0); dispAt(R.uG, R.cases[ci].uL, m1, f, u1);
          for (let i = 0; i < 6; i++) s0[i] = (1 - ft) * s0[i] + ft * s1[i];
          for (let i = 0; i < 3; i++) u0[i] = (1 - ft) * u0[i] + ft * u1[i];
          val = fieldValue(sc.field, s0, u0, ctxFor(c, R.part?.[ft < 0.5 ? m0 : m1]));
          cache.set(key, val);
          return val;
        }
      }
    }
    if (n0 >= 0 && n1 >= 0) {
      stressAt(src.sG, src.sL, n0, f, s0); stressAt(src.sG, src.sL, n1, f, s1);
      dispAt(src.uG, src.uL, n0, f, u0); dispAt(src.uG, src.uL, n1, f, u1);
      for (let i = 0; i < 6; i++) s0[i] = (1 - t) * s0[i] + t * s1[i];
      for (let i = 0; i < 3; i++) u0[i] = (1 - t) * u0[i] + t * u1[i];
      const pq = d.nodes.peeq ? (1 - t) * d.nodes.peeq[n0] + t * d.nodes.peeq[n1] : 0;
      val = fieldValue(sc.field, s0, u0, ctxFor(c, d.nodes.part?.[t < 0.5 ? n0 : n1]), pq);
    }
    cache.set(key, val);
    return val;
  };
  const pos: number[] = [];
  const col: number[] = [];
  const tmp = new Float32Array(3);
  for (let v = 0; v < dims[a2]; v++)
    for (let u = 0; u < dims[a1]; u++) {
      const q = [0, 0, 0];
      q[axis] = k; q[a1] = u; q[a2] = v;
      if (!occ[q[0] + nx * (q[1] + ny * q[2])]) continue;
      const corners = [[u, v], [u + 1, v], [u + 1, v + 1], [u, v + 1]];
      const vals = corners.map(([cu, cv]) => corner(cu, cv));
      if (vals.some((x) => x === null)) continue;
      const pts = corners.map(([cu, cv]) => {
        const p = [0, 0, 0];
        p[axis] = at; p[a1] = origin[a1] + cu * h; p[a2] = origin[a2] + cv * h;
        return p;
      });
      for (const i of [0, 1, 2, 0, 2, 3]) {
        pos.push(...pts[i]);
        colorize(sc, vals[i]!, tmp, 0);
        col.push(tmp[0], tmp[1], tmp[2]);
      }
    }
  return { positions: Float32Array.from(pos), colors: Float32Array.from(col) };
}

/** Extent of the voxel model along an axis (for the section slider). */
export function axisRange(d: ResultData, axis: Axis): [number, number] {
  const n = [d.grid.nx, d.grid.ny, d.grid.nz][axis];
  return [d.grid.origin[axis], d.grid.origin[axis] + n * d.grid.h];
}

export interface Probe {
  id: number;
  /** display vertex indices and barycentric weights of the picked point */
  verts: [number, number, number];
  bary: [number, number, number];
  pos: Vec3;
}

export interface ProbeValues {
  vm: number;
  s1: number;
  s3: number;
  disp: number;
  layer: number | null;
  sf: number;
}

export function probeValues(d: ResultData, ci: number, p: Probe, f: Factors, c: FieldContext): ProbeValues {
  const src = displaySource(d, ci);
  const s = new Float64Array(6), u = new Float64Array(3), ts = new Float64Array(6), tu = new Float64Array(3);
  for (let k = 0; k < 3; k++) {
    stressAt(src.sG, src.sL, p.verts[k], f, ts);
    dispAt(src.uG, src.uL, p.verts[k], f, tu);
    for (let i = 0; i < 6; i++) s[i] += p.bary[k] * ts[i];
    for (let i = 0; i < 3; i++) u[i] += p.bary[k] * tu[i];
  }
  const pr = principal3(s);
  const main = p.verts[p.bary.indexOf(Math.max(...p.bary))];
  c = ctxFor(c, d.display.part?.[main]);
  return {
    vm: vonMises6(s), s1: pr[0], s3: pr[2], disp: Math.hypot(u[0], u[1], u[2]),
    layer: c.printDir ? layerEquivalent(s, 0, c.printDir) : null,
    sf: localSafety(s, c),
  };
}

/**
 * Exaggeration of the deformed shape: the largest displacement is drawn as ~8 % of the part size, rounded down
 * to 1 / 2 / 5 × 10ⁿ so that the label is readable; never below 1 (large deformations are drawn as they are).
 * trueScale = 1:1. Returns 0 when the deformed shape is off.
 */
export function deformScale(size: number, maxDisp: number, deformed: boolean, trueScale: boolean): number {
  if (!deformed) return 0;
  if (trueScale || !(maxDisp > 0)) return 1;
  const raw = (0.08 * size) / maxDisp;
  if (raw <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
}
