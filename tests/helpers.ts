import { boxMesh, fromSoup, selectTriangles, type TriMesh } from '../src/core/mesh';
import type { FEData } from '../src/core/analysis';

/** Beam along x: [0,L] x [0,b] x [0,h]. */
export function beam(L: number, b: number, h: number): TriMesh {
  return boxMesh([0, 0, 0], [L, b, h]);
}

/** Triangles whose outward normal points along the given axis direction. */
export function facesWithNormal(m: TriMesh, axis: 0 | 1 | 2, sign: 1 | -1): number[] {
  return selectTriangles(m, (_x, _y, _z, n) => n[axis] * sign > 0.99);
}

/** Mean of a nodal field component over nodes matching pred. */
export function meanOver(
  fe: FEData, field: Float64Array, comps: number, comp: number,
  pred: (x: number, y: number, z: number) => boolean,
): number {
  let s = 0, c = 0;
  const { coords } = fe;
  for (let n = 0; n < coords.length / 3; n++) {
    if (!pred(coords[n * 3], coords[n * 3 + 1], coords[n * 3 + 2])) continue;
    s += field[n * comps + comp];
    c++;
  }
  if (c === 0) throw new Error('no nodes matched');
  return s / c;
}

export const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) < tol;

export function relErr(value: number, ref: number): number {
  return Math.abs(value - ref) / Math.abs(ref);
}

/** Closed cylinder along x from 0 to L with radius r (n segments). */
export function cylinderX(L: number, r: number, n = 64): TriMesh {
  const soup: number[] = [];
  for (let i = 0; i < n; i++) {
    const a0 = (2 * Math.PI * i) / n, a1 = (2 * Math.PI * (i + 1)) / n;
    const y0 = r * Math.cos(a0), z0 = r * Math.sin(a0), y1 = r * Math.cos(a1), z1 = r * Math.sin(a1);
    soup.push(0, y0, z0, L, y0, z0, L, y1, z1);
    soup.push(0, y0, z0, L, y1, z1, 0, y1, z1);
    soup.push(0, 0, 0, 0, y0, z0, 0, y1, z1);
    soup.push(L, 0, 0, L, y1, z1, L, y0, z0);
  }
  return fromSoup(soup);
}

/** Rotate mesh about z by angle (rad). */
export function rotateZ(m: TriMesh, ang: number): TriMesh {
  const c = Math.cos(ang), s = Math.sin(ang);
  const p = new Float64Array(m.positions.length);
  for (let i = 0; i < p.length; i += 3) {
    p[i] = c * m.positions[i] - s * m.positions[i + 1];
    p[i + 1] = s * m.positions[i] + c * m.positions[i + 1];
    p[i + 2] = m.positions[i + 2];
  }
  return { positions: p, indices: m.indices };
}
