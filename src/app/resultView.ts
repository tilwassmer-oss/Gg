/** Colours, deformed shape and section planes of a result, for the current "what if" scenario. */
import type { Limits } from '../core/evaluate';
import { dispFrom, vmFromQ, type Factors, type ResultData } from '../core/whatif';

export type ViewMode = 'stress' | 'disp' | 'safety';
export type Axis = 0 | 1 | 2;

type RGB = [number, number, number];
const STOPS: [number, RGB][] = [
  [0.0, [0.17, 0.35, 0.85]],
  [0.25, [0.1, 0.7, 0.85]],
  [0.5, [0.2, 0.75, 0.3]],
  [0.75, [0.98, 0.8, 0.1]],
  [1.0, [0.86, 0.15, 0.15]],
];
export const SAFETY_RGB: Record<'green' | 'yellow' | 'red', RGB> = {
  green: [0.18, 0.62, 0.27],
  yellow: [0.94, 0.71, 0.0],
  red: [0.88, 0.19, 0.19],
};

export function ramp(t: number, out: Float32Array, o: number): void {
  const x = t > 0 ? (t < 1 ? t : 1) : 0;
  for (let i = 1; i < STOPS.length; i++) {
    if (x <= STOPS[i][0]) {
      const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i];
      const f = (x - a) / (b - a);
      out[o] = ca[0] + f * (cb[0] - ca[0]);
      out[o + 1] = ca[1] + f * (cb[1] - ca[1]);
      out[o + 2] = ca[2] + f * (cb[2] - ca[2]);
      return;
    }
  }
}

export interface ColorScale {
  mode: ViewMode;
  /** upper end of the colour scale (MPa or mm) */
  max: number;
  allowable: number;
  limits: Limits;
}

/** Colour for a vertex with von Mises `vm` and displacement magnitude `d`. */
export function colorize(s: ColorScale, vm: number, d: number, out: Float32Array, o: number): void {
  if (s.mode === 'stress') ramp(s.max > 0 ? vm / s.max : 0, out, o);
  else if (s.mode === 'disp') ramp(s.max > 0 ? d / s.max : 0, out, o);
  else {
    const sf = vm > 0 ? s.allowable / vm : Infinity;
    const c = sf >= s.limits.green ? SAFETY_RGB.green : sf >= s.limits.yellow ? SAFETY_RGB.yellow : SAFETY_RGB.red;
    out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2];
  }
}

/** Vertex colours and displacement vectors of the display surface. */
export function surfaceView(d: ResultData, f: Factors, s: ColorScale): { colors: Float32Array; disp: Float32Array } {
  const { q, uG, uL } = d.display;
  const n = q.length / 3;
  const colors = new Float32Array(n * 3);
  const disp = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) disp[i * 3 + k] = (f.rhoScale * uG[i * 3 + k] + f.lambda * uL[i * 3 + k]) * f.eScale;
    colorize(s, vmFromQ(q, i, f), Math.hypot(disp[i * 3], disp[i * 3 + 1], disp[i * 3 + 2]), colors, i * 3);
  }
  return { colors, disp };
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
export function sectionView(d: ResultData, lookup: Int32Array, axis: Axis, at: number, f: Factors, s: ColorScale): Section {
  const { nx, ny, nz, h, origin, occ } = d.grid;
  const dims = [nx, ny, nz];
  const rel = (at - origin[axis]) / h;
  let k = Math.floor(rel);
  if (k < 0 || k >= dims[axis]) return { positions: new Float32Array(0), colors: new Float32Array(0) };
  const t = rel - k;
  const a1 = ((axis + 1) % 3) as Axis, a2 = ((axis + 2) % 3) as Axis;
  const gx = nx + 1, gy = ny + 1;
  const gIdx = (c: number[]) => c[0] + gx * (c[1] + gy * c[2]);
  const pos: number[] = [];
  const col: number[] = [];
  const tmp = new Float32Array(3);
  const { q, uG, uL } = d.nodes;
  // value at an in-plane grid point (u, v) = mix of the nodes at layer k and k+1
  const corner = (u: number, v: number): { vm: number; dm: number } | null => {
    const c = [0, 0, 0];
    c[axis] = k; c[a1] = u; c[a2] = v;
    const n0 = lookup[gIdx(c)];
    c[axis] = k + 1;
    const n1 = lookup[gIdx(c)];
    if (n0 < 0 || n1 < 0) return null;
    // interpolate stress tensor quadratic form approximately via vm, displacement via vectors
    const vm = (1 - t) * vmFromQ(q, n0, f) + t * vmFromQ(q, n1, f);
    const dm = (1 - t) * dispFrom(uG, uL, n0, f) + t * dispFrom(uG, uL, n1, f);
    return { vm, dm };
  };
  const cell = (c: number[]) => occ[c[0] + nx * (c[1] + ny * c[2])];
  for (let v = 0; v < dims[a2]; v++)
    for (let u = 0; u < dims[a1]; u++) {
      const c = [0, 0, 0];
      c[axis] = k; c[a1] = u; c[a2] = v;
      if (!cell(c)) continue;
      const corners = [[u, v], [u + 1, v], [u + 1, v + 1], [u, v + 1]];
      const vals = corners.map(([cu, cv]) => corner(cu, cv));
      if (vals.some((x) => !x)) continue;
      const pts = corners.map(([cu, cv]) => {
        const p = [0, 0, 0];
        p[axis] = at; p[a1] = origin[a1] + cu * h; p[a2] = origin[a2] + cv * h;
        return p;
      });
      for (const i of [0, 1, 2, 0, 2, 3]) {
        pos.push(...pts[i]);
        colorize(s, vals[i]!.vm, vals[i]!.dm, tmp, 0);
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
