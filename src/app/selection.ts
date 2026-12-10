// Brush / lasso selection (D5.2): pure helpers for the selection draft and its undo / redo stack.
import { pointTriangleDist2 } from '../core/bc';
import { meshBBox, type TriMesh, type Vec3 } from '../core/mesh';

/** How the next support or face load is picked: one click (flood fill by angle), brush strokes or a lasso. */
export type SelectMode = 'click' | 'brush' | 'lasso';

/** Selection draft with history. `present` is sorted and free of duplicates; arrays are never mutated. */
export interface SelHistory {
  past: number[][];
  present: number[];
  future: number[][];
}

export const HISTORY_MAX = 50;

export const emptyHistory = (): SelHistory => ({ past: [], present: [], future: [] });

function same(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Make `next` the current selection (one undo step). No step when nothing changes. */
export function commit(h: SelHistory, next: Iterable<number>): SelHistory {
  const present = normalize(next);
  if (same(present, h.present)) return h;
  const past = [...h.past, h.present];
  if (past.length > HISTORY_MAX) past.shift();
  return { past, present, future: [] };
}

export function undo(h: SelHistory): SelHistory {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] };
}

export function redo(h: SelHistory): SelHistory {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) };
}

/** Sorted, duplicate-free copy. */
export function normalize(tris: Iterable<number>): number[] {
  return [...new Set(tris)].sort((a, b) => a - b);
}

/** `base` with `add` added, or with `add` removed when `remove` is set. */
export function combine(base: Iterable<number>, add: Iterable<number>, remove: boolean): number[] {
  const s = new Set(base);
  for (const t of add) {
    if (remove) s.delete(t);
    else s.add(t);
  }
  return normalize(s);
}

/**
 * Close pinholes in a lasso selection: triangles too small to cover a pixel of the pick buffer are missed, so
 * every triangle whose three neighbours are all selected is added (repeated until nothing changes, at most 4 times).
 */
export function fillHoles(sel: Iterable<number>, adj: Int32Array): number[] {
  const s = new Set(sel);
  for (let pass = 0; pass < 4; pass++) {
    const add: number[] = [];
    const seen = new Set<number>();
    for (const t of s)
      for (let e = 0; e < 3; e++) {
        const o = adj[t * 3 + e];
        if (o < 0 || s.has(o) || seen.has(o)) continue;
        seen.add(o);
        let all = true;
        for (let f = 0; f < 3 && all; f++) {
          const q = adj[o * 3 + f];
          all = q >= 0 && s.has(q);
        }
        if (all) add.push(o);
      }
    if (!add.length) break;
    for (const t of add) s.add(t);
  }
  return normalize(s);
}

/** Even-odd test of point (x, y) against polygon `poly` (flat x, y list). */
export function insidePolygon(x: number, y: number, poly: number[]): boolean {
  let inside = false;
  const n = poly.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[2 * i], yi = poly[2 * i + 1], xj = poly[2 * j], yj = poly[2 * j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Tolerance for distance tests: 1e-4 of the largest model dimension. */
export function meshEps(m: TriMesh): number {
  const bb = meshBBox(m);
  return 1e-4 * Math.max(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]);
}

/**
 * Triangles connected to `seed` that come within `r` of `center` (at least the seed). Used for circular loads and
 * for the brush: connectivity keeps the brush on the surface that was hit (not the opposite wall of a thin part).
 */
export function discRegion(m: TriMesh, adj: Int32Array, seed: number, center: Vec3, r: number, eps = meshEps(m)): number[] {
  const p = m.positions, ix = m.indices;
  const a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 0], c: Vec3 = [0, 0, 0];
  const near = (t: number) => {
    for (let d = 0; d < 3; d++) { a[d] = p[ix[t * 3] * 3 + d]; b[d] = p[ix[t * 3 + 1] * 3 + d]; c[d] = p[ix[t * 3 + 2] * 3 + d]; }
    return pointTriangleDist2(center[0], center[1], center[2], a, b, c) <= (r + eps) ** 2;
  };
  const seen = new Set([seed]);
  const out: number[] = [];
  const stack = [seed];
  while (stack.length) {
    const t = stack.pop()!;
    out.push(t);
    for (let e = 0; e < 3; e++) {
      const o = adj[t * 3 + e];
      if (o < 0 || seen.has(o)) continue;
      seen.add(o);
      if (near(o)) stack.push(o);
    }
  }
  return out;
}
