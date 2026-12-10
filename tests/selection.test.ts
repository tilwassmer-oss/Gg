import { describe, expect, it } from 'vitest';
import { triangleAdjacency, type TriMesh } from '../src/core/mesh';
import { combine, commit, discRegion, emptyHistory, fillHoles, HISTORY_MAX, insidePolygon, normalize, redo, undo } from '../src/app/selection';

/** Flat n×n grid of squares in z = 0, two triangles each (triangle 2k and 2k+1 form square k). */
function grid(n: number): TriMesh {
  const pos: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) pos.push(i, j, 0);
  const idx: number[] = [];
  const v = (i: number, j: number) => j * (n + 1) + i;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) idx.push(v(i, j), v(i + 1, j), v(i + 1, j + 1), v(i, j), v(i + 1, j + 1), v(i, j + 1));
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

describe('selection history', () => {
  it('commit, undo and redo step through the states', () => {
    let h = emptyHistory();
    h = commit(h, [3, 1, 2]);
    h = commit(h, [1, 2, 3, 4]);
    expect(h.present).toEqual([1, 2, 3, 4]);
    h = undo(h);
    expect(h.present).toEqual([1, 2, 3]);
    h = undo(h);
    expect(h.present).toEqual([]);
    expect(undo(h)).toBe(h);
    h = redo(h);
    expect(h.present).toEqual([1, 2, 3]);
    // a new step drops the redo branch
    h = commit(h, [9]);
    expect(h.future).toEqual([]);
    expect(redo(h)).toBe(h);
  });

  it('an unchanged selection adds no step, and the history is capped', () => {
    let h = commit(emptyHistory(), [1, 2]);
    expect(commit(h, [2, 1, 1])).toBe(h);
    for (let i = 0; i < HISTORY_MAX + 20; i++) h = commit(h, [i + 10]);
    expect(h.past.length).toBe(HISTORY_MAX);
  });

  it('combine adds and removes', () => {
    expect(combine([1, 2, 3], [3, 4], false)).toEqual([1, 2, 3, 4]);
    expect(combine([1, 2, 3], [2, 7], true)).toEqual([1, 3]);
    expect(normalize([5, 1, 5])).toEqual([1, 5]);
  });
});

describe('selection geometry', () => {
  it('point in polygon (even-odd, concave)', () => {
    const L = [0, 0, 4, 0, 4, 1, 1, 1, 1, 4, 0, 4];
    expect(insidePolygon(0.5, 0.5, L)).toBe(true);
    expect(insidePolygon(3, 0.5, L)).toBe(true);
    expect(insidePolygon(3, 3, L)).toBe(false);
    expect(insidePolygon(-1, 0.5, L)).toBe(false);
  });

  it('fillHoles closes a pinhole but does not grow the border', () => {
    const m = grid(5);
    const adj = triangleAdjacency(m);
    const all = Array.from({ length: m.indices.length / 3 }, (_, i) => i);
    // square 12 is the centre of the 5×5 grid: remove one of its triangles
    const holed = all.filter((t) => t !== 24);
    expect(fillHoles(holed, adj)).toEqual(all);
    // a single selected triangle stays alone
    expect(fillHoles([0], adj)).toEqual([0]);
  });

  it('the brush region is a disc around the point', () => {
    const m = grid(10);
    const adj = triangleAdjacency(m);
    const seed = 2 * (5 * 10 + 5); // square (5, 5)
    const r = discRegion(m, adj, seed, [5.5, 5.5, 0], 1.2);
    const centres = r.map((t) => {
      const ix = m.indices;
      let x = 0, y = 0;
      for (let k = 0; k < 3; k++) { x += m.positions[ix[t * 3 + k] * 3]; y += m.positions[ix[t * 3 + k] * 3 + 1]; }
      return [x / 3, y / 3];
    });
    expect(r).toContain(seed);
    expect(centres.every(([x, y]) => Math.hypot(x - 5.5, y - 5.5) < 1.2 + 1)).toBe(true);
    expect(r.length).toBeGreaterThan(8);
    expect(r.length).toBeLessThan(40);
  });
});
