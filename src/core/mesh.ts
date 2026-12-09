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
  // find an axis: an edge, reachable over (nearly) coplanar facets from the seed, between two facets
  // that bend by 0.5°..80° and are both perpendicular to that edge
  const flat = floodSelect(m, adj, seed, 0.5);
  const inFlat = new Set(flat);
  let axis: Vec3 | null = null;
  for (const t of flat) {
    for (let e = 0; e < 3 && !axis; e++) {
      const o = adj[t * 3 + e];
      if (o < 0 || inFlat.has(o)) continue;
      const c = dot(t, o);
      if (c < COS_MAX_KINK || c > Math.cos((0.5 * Math.PI) / 180)) continue;
      const ed = sharedEdge(t, o);
      if (!ed) continue;
      const nt = Math.abs(N[t * 3] * ed[0] + N[t * 3 + 1] * ed[1] + N[t * 3 + 2] * ed[2]);
      const no = Math.abs(N[o * 3] * ed[0] + N[o * 3 + 1] * ed[1] + N[o * 3 + 2] * ed[2]);
      if (nt < SIN_TOL && no < SIN_TOL) axis = ed;
    }
    if (axis) break;
  }
  if (!axis) return { triangles: floodSelectSmooth(m, adj, seed, smoothTolDeg), axis: null };
  const a = axis;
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
  return { triangles: out, axis };
}
