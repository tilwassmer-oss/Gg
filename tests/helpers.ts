import * as THREE from 'three';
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

/** Box [0,L]x[0,b]x[0,h] whose faces are split into small quads (edge ~cell) so sub-regions can be selected. */
export function gridBox(L: number, b: number, h: number, cell = 1): TriMesh {
  const soup: number[] = [];
  const quad = (o: number[], u: number[], v: number[], nu: number, nv: number) => {
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++) {
        const P = (a: number, c: number) => [0, 1, 2].map((d) => o[d] + (u[d] * a) / nu + (v[d] * c) / nv);
        const p00 = P(i, j), p10 = P(i + 1, j), p11 = P(i + 1, j + 1), p01 = P(i, j + 1);
        soup.push(...p00, ...p10, ...p11, ...p00, ...p11, ...p01);
      }
  };
  const n = (len: number) => Math.max(1, Math.round(len / cell));
  // each face: origin, u, v with u x v = outward normal
  quad([0, 0, 0], [0, b, 0], [L, 0, 0], n(b), n(L)); // z = 0, normal -z
  quad([0, 0, h], [L, 0, 0], [0, b, 0], n(L), n(b)); // z = h, +z
  quad([0, 0, 0], [L, 0, 0], [0, 0, h], n(L), n(h)); // y = 0, -y
  quad([0, b, 0], [0, 0, h], [L, 0, 0], n(h), n(L)); // y = b, +y
  quad([0, 0, 0], [0, 0, h], [0, b, 0], n(h), n(b)); // x = 0, -x
  quad([L, 0, 0], [0, b, 0], [0, 0, h], n(b), n(h)); // x = L, +x
  return fromSoup(soup);
}

/** Box [0,L]x[0,b]x[0,h] with a through hole along y, centre (cx, cz), radius r. */
export function boxWithHoleY(L: number, b: number, h: number, cx: number, cz: number, r: number, seg = 48): TriMesh {
  return boxWithChamferedHoleY(L, b, h, cx, cz, r, 0, 0, seg);
}

/**
 * Plate L (x) × b (y) × h (z) with a hole along y of radius r; 45° chamfer of size cTop at y = b and cBot at y = 0
 * (cTop = cBot = 0: plain hole; one side only: countersink).
 */
export function boxWithChamferedHoleY(
  L: number, b: number, h: number, cx: number, cz: number, r: number, cTop: number, cBot: number, seg = 48,
): TriMesh {
  const soup: number[] = [];
  const push = (pts: number[][], want: number[]) => {
    const [a, c, d] = pts;
    const u = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const ok = n[0] * want[0] + n[1] * want[1] + n[2] * want[2] > 0;
    soup.push(...a, ...(ok ? c : d), ...(ok ? d : c));
  };
  // outline subdivided along the edges so that the rectangle has enough vertices
  const outline: [number, number][] = [];
  const nE = 24;
  const corners: [number, number][] = [[0, 0], [L, 0], [L, h], [0, h]];
  for (let e = 0; e < 4; e++) {
    const [p, q] = [corners[e], corners[(e + 1) % 4]];
    const k = e % 2 === 0 ? nE : Math.max(2, Math.round(nE * h / L));
    for (let i = 0; i < k; i++) outline.push([p[0] + ((q[0] - p[0]) * i) / k, p[1] + ((q[1] - p[1]) * i) / k]);
  }
  const ringOf = (rr: number) => {
    const ring: [number, number][] = [];
    for (let i = 0; i < seg; i++) ring.push([cx + rr * Math.cos((-2 * Math.PI * i) / seg), cz + rr * Math.sin((-2 * Math.PI * i) / seg)]);
    return ring;
  };
  for (const [y, ny, rr] of [[0, -1, r + cBot], [b, 1, r + cTop]] as const) {
    const ring = ringOf(rr);
    const all = [...outline, ...ring];
    const tris = THREE.ShapeUtils.triangulateShape(
      outline.map(([x, z]) => new THREE.Vector2(x, z)),
      [ring.map(([x, z]) => new THREE.Vector2(x, z))],
    );
    for (const [i, j, k] of tris) push([[all[i][0], y, all[i][1]], [all[j][0], y, all[j][1]], [all[k][0], y, all[k][1]]], [0, ny, 0]);
  }
  // outer walls
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i], q = outline[(i + 1) % outline.length];
    const mx = (p[0] + q[0]) / 2, mz = (p[1] + q[1]) / 2;
    const want = [Math.abs(mx - L) < 1e-9 ? 1 : Math.abs(mx) < 1e-9 ? -1 : 0, 0, Math.abs(mz - h) < 1e-9 ? 1 : Math.abs(mz) < 1e-9 ? -1 : 0];
    push([[p[0], 0, p[1]], [q[0], 0, q[1]], [q[0], b, q[1]]], want);
    push([[p[0], 0, p[1]], [q[0], b, q[1]], [p[0], b, p[1]]], want);
  }
  // hole wall: bands between rings (y, radius), normal points into the hole
  const bands: [number, number][] = [];
  if (cBot > 0) bands.push([0, r + cBot]);
  bands.push([cBot, r], [b - cTop, r]);
  if (cTop > 0) bands.push([b, r + cTop]);
  if (cBot === 0) bands[0] = [0, r];
  if (cTop === 0) bands[bands.length - 1] = [b, r];
  for (let s2 = 0; s2 + 1 < bands.length; s2++) {
    const [y0, r0] = bands[s2], [y1, r1] = bands[s2 + 1];
    const R0 = ringOf(r0), R1 = ringOf(r1);
    for (let i = 0; i < seg; i++) {
      const j = (i + 1) % seg;
      const ang = (-2 * Math.PI * (i + 0.5)) / seg;
      const want = [-Math.cos(ang), r1 > r0 ? 1 : r1 < r0 ? -1 : 0, -Math.sin(ang)];
      const A = [R0[i][0], y0, R0[i][1]], B = [R0[j][0], y0, R0[j][1]], C = [R1[j][0], y1, R1[j][1]], D = [R1[i][0], y1, R1[i][1]];
      push([A, B, C], want);
      push([A, C, D], want);
    }
  }
  return fromSoup(soup);
}

/** Beam 120x10x10 with transverse holes (along y, r = 2) at x = 5 and x = 115, on the neutral axis. */
export function beamTwoHoles(): TriMesh {
  const a = boxWithHoleY(60, 10, 10, 5, 5, 2);
  const soup: number[] = [];
  for (const mir of [false, true])
    for (let t = 0; t < a.indices.length; t += 3) {
      const vs = [0, 1, 2].map((k) => {
        const v = a.indices[t + k] * 3;
        const x = a.positions[v];
        return [mir ? 120 - x : x, a.positions[v + 1], a.positions[v + 2]];
      });
      if (mir) [vs[1], vs[2]] = [vs[2], vs[1]];
      if (vs.every((p) => Math.abs(p[0] - 60) < 1e-9)) continue; // internal faces at x = 60
      soup.push(...vs.flat());
    }
  return fromSoup(soup);
}

/** Hole-wall triangles of a hole along y with centre (cx, cz) and radius r. */
export function holeTriangles(m: TriMesh, cx: number, cz: number, r: number): number[] {
  return selectTriangles(m, (x, _y, z, n) => Math.hypot(x - cx, z - cz) < r * 1.05 && Math.abs(n[1]) < 0.1);
}
