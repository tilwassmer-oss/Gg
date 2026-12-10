/**
 * Indexed triangle mesh utilities. Units: mm.
 */
export interface TriMesh {
  /** xyz per vertex */
  positions: Float64Array;
  /** 3 vertex indices per triangle */
  indices: Uint32Array;
}

export type Vec3 = [number, number, number];

export interface BBox {
  min: Vec3;
  max: Vec3;
}

/** Build an indexed mesh from a triangle soup (9 numbers per triangle), merging coincident vertices. */
export function fromSoup(soup: ArrayLike<number>): TriMesh {
  const nTri = Math.floor(soup.length / 9);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < nTri * 9; i += 3) {
    const x = soup[i], y = soup[i + 1], z = soup[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  const tol = diag * 1e-7;
  const map = new Map<string, number>();
  const pos: number[] = [];
  const idx: number[] = [];
  const tri = [0, 0, 0];
  for (let t = 0; t < nTri; t++) {
    for (let c = 0; c < 3; c++) {
      const o = t * 9 + c * 3;
      const x = soup[o], y = soup[o + 1], z = soup[o + 2];
      const key = `${Math.round(x / tol)},${Math.round(y / tol)},${Math.round(z / tol)}`;
      let v = map.get(key);
      if (v === undefined) {
        v = pos.length / 3;
        pos.push(x, y, z);
        map.set(key, v);
      }
      tri[c] = v;
    }
    if (tri[0] === tri[1] || tri[1] === tri[2] || tri[0] === tri[2]) continue;
    idx.push(tri[0], tri[1], tri[2]);
  }
  const mesh: TriMesh = { positions: new Float64Array(pos), indices: new Uint32Array(idx) };
  // Ensure outward orientation (positive volume)
  if (meshVolume(mesh) < 0) flipOrientation(mesh);
  return mesh;
}

export function flipOrientation(m: TriMesh): void {
  const ix = m.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t + 1];
    ix[t + 1] = ix[t + 2];
    ix[t + 2] = a;
  }
}

export function triangleCount(m: TriMesh): number {
  return m.indices.length / 3;
}

export function meshBBox(m: TriMesh): BBox {
  const p = m.positions;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let d = 0; d < 3; d++) {
      const v = p[i + d];
      if (v < min[d]) min[d] = v;
      if (v > max[d]) max[d] = v;
    }
  }
  return { min, max };
}

/** Signed volume via divergence theorem (mm³). */
export function meshVolume(m: TriMesh): number {
  const p = m.positions, ix = m.indices;
  let v = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const bx = p[b], by = p[b + 1], bz = p[b + 2];
    const cx = p[c], cy = p[c + 1], cz = p[c + 2];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

/** Unit normal and area of triangle t. */
export function triangleNormal(m: TriMesh, t: number, out: Vec3 = [0, 0, 0]): number {
  const p = m.positions, ix = m.indices;
  const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3;
  const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
  const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len > 0) {
    out[0] = nx / len; out[1] = ny / len; out[2] = nz / len;
  } else {
    out[0] = 0; out[1] = 0; out[2] = 0;
  }
  return len / 2;
}

/** Surface area of a set of triangles (mm²). */
export function trianglesArea(m: TriMesh, tris: Iterable<number>): number {
  let a = 0;
  const n: Vec3 = [0, 0, 0];
  for (const t of tris) a += triangleNormal(m, t, n);
  return a;
}

/** For each triangle, the indices of its 3 edge-neighbours (-1 if none / non-manifold). */
export function triangleAdjacency(m: TriMesh): Int32Array {
  const ix = m.indices;
  const nTri = ix.length / 3;
  const adj = new Int32Array(nTri * 3).fill(-1);
  const edges = new Map<number, number>();
  const nv = m.positions.length / 3;
  for (let t = 0; t < nTri; t++) {
    for (let e = 0; e < 3; e++) {
      const a = ix[t * 3 + e], b = ix[t * 3 + ((e + 1) % 3)];
      const key = a < b ? a * nv + b : b * nv + a;
      const other = edges.get(key);
      if (other === undefined) {
        edges.set(key, t * 3 + e);
      } else if (other >= 0) {
        const ot = Math.floor(other / 3), oe = other % 3;
        adj[t * 3 + e] = ot;
        adj[ot * 3 + oe] = t;
        edges.set(key, -1);
      }
    }
  }
  return adj;
}

export interface MeshCheck {
  boundaryEdges: number;
  components: number;
}

/** Topology check: open edges and number of connected shells. */
export function checkMesh(m: TriMesh): MeshCheck {
  const adj = triangleAdjacency(m);
  let boundaryEdges = 0;
  for (let i = 0; i < adj.length; i++) if (adj[i] < 0) boundaryEdges++;
  // Union-find over vertices
  const nv = m.positions.length / 3;
  const parent = new Int32Array(nv);
  for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const ix = m.indices;
  for (let t = 0; t < ix.length; t += 3) {
    const a = find(ix[t]), b = find(ix[t + 1]), c = find(ix[t + 2]);
    parent[b] = a;
    parent[find(c)] = a;
  }
  const used = new Uint8Array(nv);
  for (let i = 0; i < ix.length; i++) used[ix[i]] = 1;
  const roots = new Set<number>();
  for (let i = 0; i < nv; i++) if (used[i]) roots.add(find(i));
  return { boundaryEdges, components: roots.size };
}

export type ScaleHint = 'tooSmall' | 'tooLarge' | null;

/** Heuristic: is the model plausibly in mm? */
export function scaleHint(b: BBox): ScaleHint {
  const size = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  if (size < 2) return 'tooSmall';
  if (size > 2000) return 'tooLarge';
  return null;
}

export function scaleMesh(m: TriMesh, f: number): TriMesh {
  const p = new Float64Array(m.positions.length);
  for (let i = 0; i < p.length; i++) p[i] = m.positions[i] * f;
  return { positions: p, indices: m.indices };
}

/** Axis-aligned box mesh (12 triangles, outward). */
export function boxMesh(min: Vec3, max: Vec3): TriMesh {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const v = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const f = [
    [0, 3, 2], [0, 2, 1], // z0
    [4, 5, 6], [4, 6, 7], // z1
    [0, 1, 5], [0, 5, 4], // y0
    [3, 7, 6], [3, 6, 2], // y1
    [0, 4, 7], [0, 7, 3], // x0
    [1, 2, 6], [1, 6, 5], // x1
  ];
  return {
    positions: new Float64Array(v.flat()),
    indices: new Uint32Array(f.flat()),
  };
}

/** Triangles of m for which pred(centroid, unit normal) is true. */
export function selectTriangles(
  m: TriMesh,
  pred: (cx: number, cy: number, cz: number, n: Vec3) => boolean,
): number[] {
  const out: number[] = [];
  const n: Vec3 = [0, 0, 0];
  const p = m.positions, ix = m.indices;
  for (let t = 0; t < ix.length / 3; t++) {
    triangleNormal(m, t, n);
    const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3;
    const cx = (p[a] + p[b] + p[c]) / 3, cy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3, cz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3;
    if (pred(cx, cy, cz, n)) out.push(t);
  }
  return out;
}

/**
 * Flood-fill selection from a seed triangle across shared edges; a triangle joins if its
 * normal is within tolDeg of the seed normal.
 */
export function floodSelect(m: TriMesh, adj: Int32Array, seed: number, tolDeg: number): number[] {
  const cosTol = Math.cos((tolDeg * Math.PI) / 180);
  const sn: Vec3 = [0, 0, 0], n: Vec3 = [0, 0, 0];
  triangleNormal(m, seed, sn);
  const visited = new Uint8Array(m.indices.length / 3);
  const stack = [seed];
  visited[seed] = 1;
  const out: number[] = [];
  while (stack.length) {
    const t = stack.pop()!;
    out.push(t);
    for (let e = 0; e < 3; e++) {
      const o = adj[t * 3 + e];
      if (o < 0 || visited[o]) continue;
      visited[o] = 1;
      triangleNormal(m, o, n);
      if (n[0] * sn[0] + n[1] * sn[1] + n[2] * sn[2] >= cosTol) stack.push(o);
    }
  }
  return out;
}

/**
 * Flood fill that follows smoothly curved surfaces (e.g. the wall of a hole): a neighbour is added
 * when its normal deviates by at most tolDeg from the normal of the triangle it is reached from.
 */
export function floodSelectSmooth(m: TriMesh, adj: Int32Array, seed: number, tolDeg: number): number[] {
  const cosTol = Math.cos((tolDeg * Math.PI) / 180);
  const nT = m.indices.length / 3;
  const normals = new Float64Array(nT * 3);
  const tmp: Vec3 = [0, 0, 0];
  const getN = (t: number) => {
    if (normals[t * 3] === 0 && normals[t * 3 + 1] === 0 && normals[t * 3 + 2] === 0) {
      triangleNormal(m, t, tmp);
      normals[t * 3] = tmp[0]; normals[t * 3 + 1] = tmp[1]; normals[t * 3 + 2] = tmp[2];
    }
    return t * 3;
  };
  const visited = new Uint8Array(nT);
  const stack = [seed];
  visited[seed] = 1;
  const out: number[] = [];
  while (stack.length) {
    const t = stack.pop()!;
    out.push(t);
    const a = getN(t);
    for (let e = 0; e < 3; e++) {
      const o = adj[t * 3 + e];
      if (o < 0 || visited[o]) continue;
      const b = getN(o);
      if (normals[a] * normals[b] + normals[a + 1] * normals[b + 1] + normals[a + 2] * normals[b + 2] >= cosTol) {
        visited[o] = 1;
        stack.push(o);
      }
    }
  }
  return out;
}

/**
 * Indexed surface for result display: every triangle is uniformly subdivided so that no edge is
 * longer than maxEdge (approximately); coincident vertices are shared. The triangle count is capped.
 */
export function subdivideForDisplay(
  m: TriMesh, maxEdge: number, maxTriangles = 300_000,
): { positions: Float32Array; indices: Uint32Array } {
  const p = m.positions, ix = m.indices;
  const nTri = ix.length / 3;
  const len = (a: number, b: number) => Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]);
  const levels = new Uint16Array(nTri);
  let edge = maxEdge;
  for (let attempt = 0; attempt < 30; attempt++) {
    let total = 0;
    for (let t = 0; t < nTri; t++) {
      const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3;
      const L = Math.max(len(a, b), len(b, c), len(c, a));
      const n = Math.min(64, Math.max(1, Math.ceil(L / edge)));
      levels[t] = n;
      total += n * n;
    }
    if (total <= maxTriangles) break;
    edge *= 1.4;
  }
  const bb = meshBBox(m);
  const tol = (Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]) || 1) * 1e-7;
  const map = new Map<string, number>();
  const pos: number[] = [];
  const idx: number[] = [];
  for (let t = 0; t < nTri; t++) {
    const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3;
    const n = levels[t];
    const vid = (i: number, j: number): number => {
      const x = p[a] + ((p[b] - p[a]) * i) / n + ((p[c] - p[a]) * j) / n;
      const y = p[a + 1] + ((p[b + 1] - p[a + 1]) * i) / n + ((p[c + 1] - p[a + 1]) * j) / n;
      const z = p[a + 2] + ((p[b + 2] - p[a + 2]) * i) / n + ((p[c + 2] - p[a + 2]) * j) / n;
      const key = `${Math.round(x / tol)},${Math.round(y / tol)},${Math.round(z / tol)}`;
      let v = map.get(key);
      if (v === undefined) {
        v = pos.length / 3;
        pos.push(x, y, z);
        map.set(key, v);
      }
      return v;
    };
    for (let j = 0; j < n; j++)
      for (let i = 0; i + j < n; i++) {
        idx.push(vid(i, j), vid(i + 1, j), vid(i, j + 1));
        if (i + j + 1 < n) idx.push(vid(i + 1, j), vid(i + 1, j + 1), vid(i, j + 1));
      }
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

/**
 * Select the whole wall of a hole or shaft from one clicked triangle, also for coarsely faceted
 * holes (OpenSCAD default: 5–8 segments). The axis is taken from an edge shared by two wall facets
 * that are both perpendicular to it; the fill then accepts every connected facet whose normal is
 * perpendicular to that axis (it stops at end faces and chamfers). Smooth curved walls without such
 * an edge fall back to `floodSelectSmooth`. Returns the axis too (null for the fallback).
 */
export function floodSelectHole(m: TriMesh, adj: Int32Array, seed: number, smoothTolDeg = 25): { triangles: number[]; axis: Vec3 | null } {
  const p = m.positions, ix = m.indices;
  const nT = ix.length / 3;
  const N = new Float64Array(nT * 3);
  const tmp: Vec3 = [0, 0, 0];
  for (let t = 0; t < nT; t++) {
    triangleNormal(m, t, tmp);
    N[t * 3] = tmp[0]; N[t * 3 + 1] = tmp[1]; N[t * 3 + 2] = tmp[2];
  }
  const dot = (a: number, b: number) => N[a * 3] * N[b * 3] + N[a * 3 + 1] * N[b * 3 + 1] + N[a * 3 + 2] * N[b * 3 + 2];
  const sharedEdge = (a: number, b: number): Vec3 | null => {
    const va = [ix[a * 3], ix[a * 3 + 1], ix[a * 3 + 2]];
    const common = [ix[b * 3], ix[b * 3 + 1], ix[b * 3 + 2]].filter((v) => va.includes(v));
    if (common.length < 2) return null;
    const [u, w] = common;
    const e: Vec3 = [p[w * 3] - p[u * 3], p[w * 3 + 1] - p[u * 3 + 1], p[w * 3 + 2] - p[u * 3 + 2]];
    const l = Math.hypot(...e);
    return l > 0 ? [e[0] / l, e[1] / l, e[2] / l] : null;
  };
  const SIN_TOL = Math.sin((8 * Math.PI) / 180);
  const COS_MAX_KINK = Math.cos((80 * Math.PI) / 180);
  const COS_MIN_KINK = Math.cos((0.5 * Math.PI) / 180);
  // candidate axes: the edges between the (nearly) coplanar region around the seed and its neighbours that
  // bend by 0.5°..80°. Every shared edge lies in both facet planes, so the edge alone says nothing – each
  // candidate is grown into a wall and accepted only if that wall really is a cylinder about the edge direction.
  const flat = floodSelect(m, adj, seed, 0.5);
  const inFlat = new Set(flat);
  const cands: Vec3[] = [];
  for (const t of flat) {
    for (let e = 0; e < 3; e++) {
      const o = adj[t * 3 + e];
      if (o < 0 || inFlat.has(o)) continue;
      const c = dot(t, o);
      if (c < COS_MAX_KINK || c > COS_MIN_KINK) continue;
      const ed = sharedEdge(t, o);
      if (!ed || cands.some((q) => Math.abs(q[0] * ed[0] + q[1] * ed[1] + q[2] * ed[2]) > 0.9999)) continue;
      cands.push(ed);
    }
  }
  const grow = (a: Vec3) => {
    const perp = (t: number) => Math.abs(N[t * 3] * a[0] + N[t * 3 + 1] * a[1] + N[t * 3 + 2] * a[2]) < SIN_TOL;
    const visited = new Uint8Array(nT);
    const stack = [seed];
    visited[seed] = 1;
    const out: number[] = [];
    while (stack.length) {
      const t = stack.pop()!;
      out.push(t);
      for (let e = 0; e < 3; e++) {
        const o = adj[t * 3 + e];
        if (o < 0 || visited[o] || !perp(o) || dot(t, o) < COS_MAX_KINK) continue;
        visited[o] = 1;
        stack.push(o);
      }
    }
    return out;
  };
  let best: { triangles: number[]; axis: Vec3; spread: number } | null = null;
  for (const cand of cands) {
    const tris = grow(cand);
    const fit = cylinderFit(m, tris, N);
    if (!fit) continue;
    if (Math.abs(fit.axis[0] * cand[0] + fit.axis[1] * cand[1] + fit.axis[2] * cand[2]) < Math.cos((3 * Math.PI) / 180)) continue;
    if (!best || tris.length > best.triangles.length || (tris.length === best.triangles.length && fit.spread < best.spread))
      best = { triangles: tris, axis: cand, spread: fit.spread };
  }
  if (!best) return { triangles: floodSelectSmooth(m, adj, seed, smoothTolDeg), axis: null };
  return { triangles: best.triangles, axis: best.axis };
}

/**
 * Check that facets form (part of) a cylinder: the normals span a plane (axis = direction of least normal
 * spread), the facet centres lie at one radius from a common axis line with little scatter, and each normal
 * points radially. Returns the fitted axis and the relative radius scatter, or null.
 */
export function cylinderFit(m: TriMesh, tris: number[], N?: Float64Array): { axis: Vec3; center: Vec3; radius: number; spread: number } | null {
  if (tris.length < 2) return null;
  const p = m.positions, ix = m.indices;
  const nrm = (t: number): Vec3 => {
    if (N) return [N[t * 3], N[t * 3 + 1], N[t * 3 + 2]];
    const v: Vec3 = [0, 0, 0];
    triangleNormal(m, t, v);
    return v;
  };
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const pts: { x: Vec3; n: Vec3; A: number }[] = [];
  const tmp: Vec3 = [0, 0, 0];
  for (const t of tris) {
    const A = triangleNormal(m, t, tmp);
    if (!(A > 0)) continue;
    const n = nrm(t);
    const x: Vec3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) for (let d = 0; d < 3; d++) x[d] += p[ix[t * 3 + k] * 3 + d] / 3;
    pts.push({ x, n, A });
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r][c] += A * n[r] * n[c];
  }
  if (pts.length < 2) return null;
  const { values, vectors } = eigSym3(S);
  const order = [0, 1, 2].sort((i, j) => values[i] - values[j]);
  const tr = values[0] + values[1] + values[2];
  // a flat face: all normals equal, the normal spread is one-dimensional
  if (!(values[order[1]] > 1e-3 * tr)) return null;
  const axis = vectors[order[0]];
  // 2D circle fit (Kåsa) of the facet centres in the plane perpendicular to the axis
  const u: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = normalize(cross(axis, u)), e2 = cross(axis, e1);
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sz = 0, sxz = 0, syz = 0, w = 0;
  const q = pts.map(({ x, A }) => {
    const a = x[0] * e1[0] + x[1] * e1[1] + x[2] * e1[2], b = x[0] * e2[0] + x[1] * e2[1] + x[2] * e2[2];
    const z = a * a + b * b;
    sxx += A * a * a; sxy += A * a * b; syy += A * b * b; sx += A * a; sy += A * b; w += A;
    sz += A * z; sxz += A * a * z; syz += A * b * z;
    return [a, b];
  });
  // minimise sum A (a² + b² + D a + E b + F)²
  const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, w]];
  const sol = solveSym3(M, [-sxz, -syz, -sz]);
  if (!sol) return null;
  const ca = -sol[0] / 2, cb = -sol[1] / 2;
  const R2 = ca * ca + cb * cb - sol[2];
  if (!(R2 > 0)) return null;
  const R = Math.sqrt(R2);
  let dev = 0, radial = 0;
  for (let i = 0; i < pts.length; i++) {
    const [a, b] = q[i];
    const ra = a - ca, rb = b - cb;
    const d = Math.hypot(ra, rb);
    dev += pts[i].A * (d - R) ** 2;
    const n = pts[i].n;
    const na = n[0] * e1[0] + n[1] * e1[1] + n[2] * e1[2], nb = n[0] * e2[0] + n[1] * e2[1] + n[2] * e2[2];
    radial += pts[i].A * Math.abs(na * ra + nb * rb) / (d || 1);
  }
  const spread = Math.sqrt(dev / w) / R;
  // facet centres of a polygon with n ≥ 6 sides lie within cos(180°/n) ≈ 0.87·R .. R of the circle: scatter well below 10 %;
  // normals radial (within ~25°)
  if (spread > 0.1 || radial / w < 0.9) return null;
  const center: Vec3 = [ca * e1[0] + cb * e2[0], ca * e1[1] + cb * e2[1], ca * e1[2] + cb * e2[2]];
  return { axis, center, radius: R, spread };
}

/** Eigen decomposition of a symmetric 3x3 matrix (Jacobi). Returns eigenvalues and column eigenvectors. */
export function eigSym3(A: number[][]): { values: number[]; vectors: Vec3[] } {
  const a = A.map((r) => [...r]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-300) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p], vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
  }
  return {
    values: [a[0][0], a[1][1], a[2][2]],
    vectors: [0, 1, 2].map((j) => [v[0][j], v[1][j], v[2][j]] as Vec3),
  };
}

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

function solveSym3(M: number[][], b: number[]): number[] | null {
  const [[a, b1, c], [d, e, f], [g, h, i]] = M;
  const det = a * (e * i - f * h) - b1 * (d * i - f * g) + c * (d * h - e * g);
  const sc = Math.abs(a) + Math.abs(e) + Math.abs(i);
  if (!(Math.abs(det) > 1e-12 * sc * sc * sc)) return null;
  const inv = [
    [e * i - f * h, c * h - b1 * i, b1 * f - c * e],
    [f * g - d * i, a * i - c * g, c * d - a * f],
    [d * h - e * g, b1 * g - a * h, a * e - b1 * d],
  ];
  return [0, 1, 2].map((r) => (inv[r][0] * b[0] + inv[r][1] * b[1] + inv[r][2] * b[2]) / det);
}

/** Connected shell label per triangle (triangles sharing a vertex belong to the same shell). */
export function triangleComponents(m: TriMesh): { label: Int32Array; count: number } {
  // Triangles are connected across manifold edges (exactly two triangles). Bodies that merely touch – sharing
  // vertices, an edge or a whole face – stay separate, because their common edges carry four triangles.
  const ix = m.indices;
  const nt = ix.length / 3;
  const parent = new Int32Array(nt);
  for (let i = 0; i < nt; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const nv = m.positions.length / 3;
  const edges = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      const a = ix[3 * t + k], b = ix[3 * t + ((k + 1) % 3)];
      const key = Math.min(a, b) * nv + Math.max(a, b);
      const l = edges.get(key);
      if (l) l.push(t);
      else edges.set(key, [t]);
    }
  }
  const P = m.positions;
  const unite = (x: number, y: number) => { parent[find(x)] = find(y); };
  for (const [key, l] of edges) {
    if (l.length === 2) { unite(l[0], l[1]); continue; }
    if (l.length < 2) continue;
    // non-manifold edge (bodies touching here): walk around the edge from each triangle into its interior and
    // pair it with the first triangle that runs along the edge the other way – that one closes the same body
    const va = Math.floor(key / nv), vb = key % nv;
    const e = [P[3 * vb] - P[3 * va], P[3 * vb + 1] - P[3 * va + 1], P[3 * vb + 2] - P[3 * va + 2]];
    const el = Math.hypot(e[0], e[1], e[2]) || 1;
    e[0] /= el; e[1] /= el; e[2] /= el;
    const info = l.map((t) => {
      let k = 0;
      while (ix[3 * t + k] !== va) k++;
      const forward = ix[3 * t + ((k + 1) % 3)] === vb; // edge runs va -> vb in this triangle
      const c = ix[3 * t + ((k + 1) % 3)] === vb ? ix[3 * t + ((k + 2) % 3)] : ix[3 * t + ((k + 1) % 3)];
      const w = [P[3 * c] - P[3 * va], P[3 * c + 1] - P[3 * va + 1], P[3 * c + 2] - P[3 * va + 2]];
      const d = w[0] * e[0] + w[1] * e[1] + w[2] * e[2];
      w[0] -= d * e[0]; w[1] -= d * e[1]; w[2] -= d * e[2];
      return { t, forward, w };
    });
    const u = info[0].w;
    const ul = Math.hypot(u[0], u[1], u[2]) || 1;
    const U = [u[0] / ul, u[1] / ul, u[2] / ul];
    const V = [e[1] * U[2] - e[2] * U[1], e[2] * U[0] - e[0] * U[2], e[0] * U[1] - e[1] * U[0]];
    const ang = info.map(({ w }) => Math.atan2(w[0] * V[0] + w[1] * V[1] + w[2] * V[2], w[0] * U[0] + w[1] * U[1] + w[2] * U[2]));
    for (let i = 0; i < info.length; i++) {
      // the triangle's normal is e × w for a forward edge (and the opposite otherwise); its interior lies
      // on the -normal side, i.e. rotating w about e in the negative sense for forward triangles
      const sense = info[i].forward ? -1 : 1;
      let best = -1, bestD = Infinity;
      for (let j = 0; j < info.length; j++) {
        if (j === i || info[j].forward === info[i].forward) continue;
        let dlt = (sense * (ang[j] - ang[i])) % (2 * Math.PI);
        if (dlt < 0) dlt += 2 * Math.PI;
        if (dlt < 1e-9) dlt = 2 * Math.PI;
        if (dlt < bestD) { bestD = dlt; best = j; }
      }
      if (best >= 0) unite(info[i].t, info[best].t);
    }
  }
  const map = new Map<number, number>();
  const label = new Int32Array(nt);
  for (let t = 0; t < nt; t++) {
    const r = find(t);
    let l = map.get(r);
    if (l === undefined) map.set(r, (l = map.size));
    label[t] = l;
  }
  return { label, count: map.size };
}

/** Mesh made of the given triangles (unused vertices dropped). */
export function subMesh(m: TriMesh, tris: ArrayLike<number>): TriMesh {
  const remap = new Map<number, number>();
  const pos: number[] = [];
  const idx = new Uint32Array(tris.length * 3);
  for (let q = 0; q < tris.length; q++)
    for (let k = 0; k < 3; k++) {
      const v = m.indices[tris[q] * 3 + k];
      let w = remap.get(v);
      if (w === undefined) {
        w = pos.length / 3;
        remap.set(v, w);
        pos.push(m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]);
      }
      idx[q * 3 + k] = w;
    }
  return { positions: new Float64Array(pos), indices: idx };
}

/** Concatenate meshes (vertices are not merged; bodies stay separate shells). */
export function mergeMeshes(list: TriMesh[]): TriMesh {
  let nv = 0, nt = 0;
  for (const m of list) { nv += m.positions.length; nt += m.indices.length; }
  const positions = new Float64Array(nv), indices = new Uint32Array(nt);
  let ov = 0, ot = 0;
  for (const m of list) {
    positions.set(m.positions, ov);
    for (let i = 0; i < m.indices.length; i++) indices[ot + i] = m.indices[i] + ov / 3;
    ov += m.positions.length;
    ot += m.indices.length;
  }
  return { positions, indices };
}

/**
 * Conforming refinement: edges longer than maxEdge are split at their midpoint (in both adjacent
 * triangles), round by round, until no edge is too long or the triangle count would exceed the cap.
 * Keeps the mesh watertight, so selections and the topology check are unaffected.
 */
export function refineMesh(m: TriMesh, maxEdge: number, maxTriangles = 200_000): TriMesh {
  const pos = Array.from(m.positions);
  let tri = Array.from(m.indices);
  const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const len2 = (a: number, b: number) =>
    (pos[a * 3] - pos[b * 3]) ** 2 + (pos[a * 3 + 1] - pos[b * 3 + 1]) ** 2 + (pos[a * 3 + 2] - pos[b * 3 + 2]) ** 2;
  const lim2 = maxEdge * maxEdge;
  for (let round = 0; round < 20; round++) {
    const nT = tri.length / 3;
    const marked = new Set<string>();
    for (let t = 0; t < nT; t++) {
      const v = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
      let best = -1, bl = lim2;
      for (let e = 0; e < 3; e++) {
        const l = len2(v[e], v[(e + 1) % 3]);
        if (l > bl) { bl = l; best = e; }
      }
      if (best >= 0) marked.add(key(v[best], v[(best + 1) % 3]));
    }
    if (marked.size === 0) break;
    // estimate the growth: every marked edge adds about two triangles
    if (nT + 2 * marked.size > maxTriangles) break;
    const mid = new Map<string, number>();
    for (const k of marked) {
      const [a, b] = k.split(',').map(Number);
      mid.set(k, pos.length / 3);
      pos.push((pos[a * 3] + pos[b * 3]) / 2, (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2, (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2);
    }
    const out: number[] = [];
    for (let t = 0; t < nT; t++) {
      const v = [tri[t * 3], tri[t * 3 + 1], tri[t * 3 + 2]];
      const mm = [0, 1, 2].map((e) => mid.get(key(v[e], v[(e + 1) % 3])) ?? -1);
      const cnt = mm.filter((x) => x >= 0).length;
      if (cnt === 0) out.push(v[0], v[1], v[2]);
      else if (cnt === 3) {
        out.push(v[0], mm[0], mm[2], mm[0], v[1], mm[1], mm[2], mm[1], v[2], mm[0], mm[1], mm[2]);
      } else if (cnt === 1) {
        const e = mm.findIndex((x) => x >= 0);
        const a = v[e], b = v[(e + 1) % 3], c = v[(e + 2) % 3], x = mm[e];
        out.push(a, x, c, x, b, c);
      } else {
        // two split edges: the unsplit edge is f; split into three triangles
        const f = mm.findIndex((x) => x < 0);
        const a = v[f], b = v[(f + 1) % 3], c = v[(f + 2) % 3];
        const xb = mm[(f + 1) % 3]; // on edge b-c
        const xc = mm[(f + 2) % 3]; // on edge c-a
        out.push(a, b, xb, a, xb, xc, xc, xb, c);
      }
    }
    tri = out;
  }
  return { positions: new Float64Array(pos), indices: new Uint32Array(tri) };
}
