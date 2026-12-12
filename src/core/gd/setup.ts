/**
 * Design set-up of the generative design (v2, phase 2): design space, keep (tag 2) and keep-free (tag 3) zones,
 * symmetry and load-case weights. Turns the set-up into element tags on the analysis grid and into mirror groups.
 * The set-up is plain data (stored in the project file, block `designSetup`).
 */
import { boxMesh, meshBBox, type TriMesh, type Vec3 } from '../mesh';
import { cellFractions, type VoxelGrid } from '../voxelize';
import { TAG_DESIGN, TAG_KEEP, TAG_VOID } from './pipeline';

/** keep-free shape, placed in the viewer (mm, model coordinates) */
export type AvoidShape =
  | { kind: 'box'; center: Vec3; size: Vec3; /** rotation as Euler angles XYZ, radians */ rot?: Vec3 }
  | { kind: 'cyl'; center: Vec3; radius: number; height: number; rot?: Vec3 };

export interface DesignSetup {
  /** objective: A 'stiff' (stiffest part for a share of material), B 'light' (least material for a safety factor) */
  mode: 'stiff' | 'light';
  /** share of the material of the design space (mode A) */
  volume: number;
  /** safety factor to reach (mode B) */
  sfTarget: number;
  /** smallest member thickness, mm (null: max(3·h, 1.5 mm)) */
  rMin: number | null;
  /** weight per load case (index = case), default 1 */
  weights: number[];
  /** design space: the part only, its bounding box grown by `offset` mm, or the part united with an extra body */
  space: { kind: 'part' } | { kind: 'box'; offset: number } | { kind: 'body'; name: string; mesh: TriMesh };
  keep: {
    /** zone around supports and loads */
    auto: boolean;
    /** its thickness in mm (null: one voxel, as in stage 1) */
    autoThickness: number | null;
    /** picked faces and the thickness of the zone below them, mm */
    faces: { triangles: number[]; thickness: number }[];
    /** keep the whole original surface */
    surface: boolean;
  };
  avoid: { shapes: AvoidShape[]; bodies: { name: string; mesh: TriMesh }[] };
  /** mirror planes through the centre of the design space, normal along x / y / z */
  symmetry: [boolean, boolean, boolean];
}

export function defaultDesignSetup(volume = 0.4): DesignSetup {
  return {
    mode: 'stiff', volume, sfTarget: 2, rMin: null, weights: [],
    space: { kind: 'part' },
    keep: { auto: true, autoThickness: null, faces: [], surface: false },
    avoid: { shapes: [], bodies: [] },
    symmetry: [false, false, false],
  };
}

/** a set-up read from a file: missing or broken fields get their defaults (old projects: mode A, auto keep only) */
export function migrateDesignSetup(raw: unknown, volume?: number): DesignSetup {
  const d = defaultDesignSetup(volume);
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Partial<DesignSetup>;
  const num = (v: unknown, lo: number, hi: number, def: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);
  const out: DesignSetup = {
    ...d,
    mode: r.mode === 'light' ? 'light' : 'stiff',
    volume: num(r.volume, 0.05, 0.95, d.volume),
    sfTarget: num(r.sfTarget, 1, 20, d.sfTarget),
    rMin: typeof r.rMin === 'number' && r.rMin > 0 ? r.rMin : null,
    weights: Array.isArray(r.weights) ? r.weights.map((w) => num(w, 0, 100, 1)) : [],
    symmetry: Array.isArray(r.symmetry) && r.symmetry.length === 3 ? (r.symmetry.map(Boolean) as [boolean, boolean, boolean]) : d.symmetry,
  };
  const s = r.space as DesignSetup['space'] | undefined;
  if (s?.kind === 'box') out.space = { kind: 'box', offset: num(s.offset, 0, 1e4, 5) };
  else if (s?.kind === 'body' && s.mesh?.positions && s.mesh.indices) out.space = { kind: 'body', name: String(s.name ?? ''), mesh: s.mesh };
  const k = r.keep as Partial<DesignSetup['keep']> | undefined;
  if (k) {
    out.keep = {
      auto: k.auto !== false,
      autoThickness: typeof k.autoThickness === 'number' && k.autoThickness > 0 ? k.autoThickness : null,
      faces: Array.isArray(k.faces) ? k.faces.filter((f) => f && f.triangles).map((f) => ({ triangles: Array.from(f.triangles), thickness: num(f.thickness, 0, 1e3, 1) })) : [],
      surface: !!k.surface,
    };
  }
  const a = r.avoid as Partial<DesignSetup['avoid']> | undefined;
  if (a) {
    out.avoid = {
      shapes: Array.isArray(a.shapes) ? a.shapes.filter((x) => x && (x.kind === 'box' || x.kind === 'cyl')) : [],
      bodies: Array.isArray(a.bodies) ? a.bodies.filter((b) => b?.mesh?.positions && b.mesh.indices) : [],
    };
  }
  return out;
}

/** is the set-up anything but the stage-1 default (then the extended path is used) */
export function setupIsDefault(s: DesignSetup): boolean {
  return s.space.kind === 'part' && s.keep.auto && s.keep.autoThickness == null && !s.keep.faces.length && !s.keep.surface
    && !s.avoid.shapes.length && !s.avoid.bodies.length && !s.symmetry.some(Boolean);
}

/** the mesh that bounds the design space (null: the part itself) */
export function designSpaceMesh(part: TriMesh, s: DesignSetup): TriMesh | null {
  if (s.space.kind === 'box') {
    const bb = meshBBox(part), o = s.space.offset;
    return boxMesh([bb.min[0] - o, bb.min[1] - o, bb.min[2] - o], [bb.max[0] + o, bb.max[1] + o, bb.max[2] + o]);
  }
  if (s.space.kind === 'body') return s.space.mesh;
  return null;
}

// --- geometry helpers ---

export function rotMatrix(rot?: Vec3): number[] {
  const [a, b, c] = rot ?? [0, 0, 0];
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  // R = Rx(a)·Ry(b)·Rz(c) (three.js Euler order 'XYZ'), row-major
  return [
    cb * cc, -cb * sc, sb,
    ca * sc + sa * sb * cc, ca * cc - sa * sb * sc, -sa * cb,
    sa * sc - ca * sb * cc, sa * cc + ca * sb * sc, ca * cb,
  ];
}

/** is point p inside the shape (local coordinates: Rᵀ(p − centre)) */
export function insideShape(sh: AvoidShape, p: Vec3): boolean {
  const R = rotMatrix(sh.rot);
  const d = [p[0] - sh.center[0], p[1] - sh.center[1], p[2] - sh.center[2]];
  const l = [0, 1, 2].map((j) => R[j] * d[0] + R[3 + j] * d[1] + R[6 + j] * d[2]);
  if (sh.kind === 'box') return Math.abs(l[0]) <= sh.size[0] / 2 && Math.abs(l[1]) <= sh.size[1] / 2 && Math.abs(l[2]) <= sh.size[2] / 2;
  // cylinder: axis along local y (three.js CylinderGeometry)
  return Math.abs(l[1]) <= sh.height / 2 && l[0] * l[0] + l[2] * l[2] <= sh.radius * sh.radius;
}

/** squared distance from p to triangle abc (Ericson, Real-Time Collision Detection 5.1.5) */
function distTri2(p: Vec3, a: number[], b: number[], c: number[]): number {
  const sub = (u: number[], v: number[]) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const dot = (u: number[], v: number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  let q: number[];
  if (d1 <= 0 && d2 <= 0) q = a;
  else {
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) q = b;
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); q = [a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]]; }
      else {
        const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
        if (d6 >= 0 && d5 <= d6) q = c;
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); q = [a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]]; }
          else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
              q = [b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])];
            } else {
              const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
              q = [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
            }
          }
        }
      }
    }
  }
  const e = sub(p, q);
  return dot(e, e);
}

type Grid = Pick<VoxelGrid, 'nx' | 'ny' | 'nz' | 'h' | 'origin'>;

export interface TagInput {
  grid: Grid;
  /** grid cell of each element */
  elCell: Int32Array;
  /** 8 node ids per element and the grid node of each node */
  elNodes: Int32Array;
  /** nodes at supports and loads */
  keepNodes: Uint8Array;
  /** cells inside the original part (the part's own voxels; for the surface option) */
  partOcc: Uint8Array;
  part: TriMesh;
}

export interface TagResult {
  tags: Uint8Array;
  /** hints for the user */
  hints: ('avoidHitsBc' | 'keepAll' | 'noDesign')[];
}

/** element tags for the set-up (tag 3 wins over tag 2) */
export function computeTags(inp: TagInput, s: DesignSetup): TagResult {
  const { grid, elCell, elNodes, keepNodes, partOcc, part } = inp;
  const { nx, ny, h, origin } = grid;
  const n = elCell.length;
  const tags = new Uint8Array(n).fill(TAG_DESIGN);
  const cellEl = new Int32Array(grid.nx * grid.ny * grid.nz).fill(-1);
  for (let e = 0; e < n; e++) cellEl[elCell[e]] = e;
  const ijk = (c: number) => [c % nx, Math.floor(c / nx) % ny, Math.floor(c / (nx * ny))];
  const centre = (c: number): Vec3 => { const [i, j, k] = ijk(c); return [origin[0] + (i + 0.5) * h, origin[1] + (j + 0.5) * h, origin[2] + (k + 0.5) * h]; };
  // elements at supports and loads
  const bcEl = new Uint8Array(n);
  for (let e = 0; e < n; e++) for (let a = 0; a < 8; a++) if (keepNodes[elNodes[e * 8 + a]]) { bcEl[e] = 1; break; }

  if (s.keep.auto) {
    // one voxel (touching) plus further layers up to the thickness, measured between voxel centres
    const extra = s.keep.autoThickness == null ? 0 : Math.max(0, s.keep.autoThickness - h);
    const r = Math.ceil(extra / h);
    for (let e = 0; e < n; e++) {
      if (!bcEl[e]) continue;
      tags[e] = TAG_KEEP;
      if (r === 0) continue;
      const [i, j, k] = ijk(elCell[e]);
      for (let dk = -r; dk <= r; dk++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
        if ((di * di + dj * dj + dk * dk) * h * h > extra * extra + 1e-9) continue;
        const a = i + di, b = j + dj, c = k + dk;
        if (a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= grid.nz) continue;
        const q = cellEl[a + nx * (b + ny * c)];
        if (q >= 0) tags[q] = TAG_KEEP;
      }
    }
  }
  if (s.keep.surface) {
    for (let e = 0; e < n; e++) {
      const c = elCell[e];
      if (!partOcc[c]) continue;
      const [i, j, k] = ijk(c);
      const nb = [[i - 1, j, k], [i + 1, j, k], [i, j - 1, k], [i, j + 1, k], [i, j, k - 1], [i, j, k + 1]];
      if (nb.some(([a, b, cc]) => a < 0 || b < 0 || cc < 0 || a >= nx || b >= ny || cc >= grid.nz || !partOcc[a + nx * (b + ny * cc)])) tags[e] = TAG_KEEP;
    }
  }
  const P = part.positions, I = part.indices;
  for (const f of s.keep.faces) {
    // voxels whose centre is within the thickness (at least half a voxel) of a picked triangle
    const d = Math.max(f.thickness, 0.5 * h * Math.sqrt(3));
    for (const t of f.triangles) {
      const a = [P[I[t * 3] * 3], P[I[t * 3] * 3 + 1], P[I[t * 3] * 3 + 2]];
      const b = [P[I[t * 3 + 1] * 3], P[I[t * 3 + 1] * 3 + 1], P[I[t * 3 + 1] * 3 + 2]];
      const c = [P[I[t * 3 + 2] * 3], P[I[t * 3 + 2] * 3 + 1], P[I[t * 3 + 2] * 3 + 2]];
      const lo = [0, 1, 2].map((ax) => Math.max(0, Math.floor((Math.min(a[ax], b[ax], c[ax]) - d - origin[ax]) / h)));
      const hiC = [0, 1, 2].map((ax) => Math.min([grid.nx, grid.ny, grid.nz][ax] - 1, Math.floor((Math.max(a[ax], b[ax], c[ax]) + d - origin[ax]) / h)));
      for (let k = lo[2]; k <= hiC[2]; k++) for (let j = lo[1]; j <= hiC[1]; j++) for (let i = lo[0]; i <= hiC[0]; i++) {
        const q = cellEl[i + nx * (j + ny * k)];
        if (q < 0 || tags[q] === TAG_KEEP) continue;
        if (distTri2(centre(elCell[q]), a, b, c) <= d * d) tags[q] = TAG_KEEP;
      }
    }
  }
  // keep free
  for (const sh of s.avoid.shapes) for (let e = 0; e < n; e++) if (insideShape(sh, centre(elCell[e]))) tags[e] = TAG_VOID;
  for (const b of s.avoid.bodies) {
    const fr = cellFractions(b.mesh, grid);
    for (let e = 0; e < n; e++) if (fr[elCell[e]] >= 0.5) tags[e] = TAG_VOID;
  }
  const hints: TagResult['hints'] = [];
  let hit = false, design = 0;
  for (let e = 0; e < n; e++) {
    if (bcEl[e] && tags[e] === TAG_VOID) hit = true;
    if (tags[e] === TAG_DESIGN) design++;
  }
  if (hit) hints.push('avoidHitsBc');
  if (design === 0) hints.push('noDesign');
  return { tags, hints };
}

/**
 * Mirror groups for the chosen planes (through the centre of the bounding box of the design elements, i.e. of
 * the elements that are not keep-free … all elements). Each group lists the elements that are images of each
 * other (2, 4 or 8); elements whose images are missing or have another tag are not grouped (`unpaired`).
 */
export function mirrorGroups(grid: Grid, elCell: Int32Array, tags: Uint8Array, planes: [boolean, boolean, boolean]):
  { groups: Int32Array[]; unpaired: number } {
  const { nx, ny, nz } = grid;
  const n = elCell.length;
  if (!planes.some(Boolean)) return { groups: [], unpaired: 0 };
  const cellEl = new Int32Array(nx * ny * nz).fill(-1);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let e = 0; e < n; e++) {
    const c = elCell[e];
    cellEl[c] = e;
    const ijk = [c % nx, Math.floor(c / nx) % ny, Math.floor(c / (nx * ny))];
    for (let d = 0; d < 3; d++) { lo[d] = Math.min(lo[d], ijk[d]); hi[d] = Math.max(hi[d], ijk[d]); }
  }
  const axes = [0, 1, 2].filter((d) => planes[d]);
  const seen = new Uint8Array(n);
  const groups: Int32Array[] = [];
  let unpaired = 0;
  for (let e = 0; e < n; e++) {
    if (seen[e] || tags[e] !== TAG_DESIGN) continue;
    const c = elCell[e];
    const ijk = [c % nx, Math.floor(c / nx) % ny, Math.floor(c / (nx * ny))];
    const members = new Set<number>();
    let ok = true;
    for (let mask = 0; mask < 1 << axes.length; mask++) {
      const p = ijk.slice();
      axes.forEach((d, b) => { if (mask & (1 << b)) p[d] = lo[d] + hi[d] - p[d]; });
      const q = cellEl[p[0] + nx * (p[1] + ny * p[2])];
      if (q < 0 || tags[q] !== TAG_DESIGN) { ok = false; break; }
      members.add(q);
    }
    if (!ok) { seen[e] = 1; unpaired++; continue; }
    const g = Int32Array.from([...members].sort((a, b) => a - b));
    for (const q of g) seen[q] = 1;
    if (g.length > 1) groups.push(g);
  }
  return { groups, unpaired };
}

/** average a field over the mirror groups (summed in a fixed order: the result is bit-identical in a group) */
export function symmetrize(groups: Int32Array[], v: Float64Array): void {
  for (const g of groups) {
    let s = 0;
    for (let i = 0; i < g.length; i++) s += v[g[i]];
    s /= g.length;
    for (let i = 0; i < g.length; i++) v[g[i]] = s;
  }
}

/** are the support and load nodes symmetric for the planes (otherwise the user gets a hint) */
export function bcSymmetric(grid: Grid, nodeGrid: Int32Array, keepNodes: Uint8Array, elCell: Int32Array, planes: [boolean, boolean, boolean]): boolean {
  const gx = grid.nx + 1, gy = grid.ny + 1;
  const { nx, ny } = grid;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let e = 0; e < elCell.length; e++) {
    const c = elCell[e];
    const ijk = [c % nx, Math.floor(c / nx) % ny, Math.floor(c / (nx * ny))];
    for (let d = 0; d < 3; d++) { lo[d] = Math.min(lo[d], ijk[d]); hi[d] = Math.max(hi[d] + 0, ijk[d]); }
  }
  const set = new Set<number>();
  for (let n = 0; n < keepNodes.length; n++) if (keepNodes[n]) set.add(nodeGrid[n]);
  for (const g of set) {
    const p = [g % gx, Math.floor(g / gx) % gy, Math.floor(g / (gx * gy))];
    for (let d = 0; d < 3; d++) {
      if (!planes[d]) continue;
      const q = p.slice();
      // nodes run from lo to hi + 1
      q[d] = lo[d] + hi[d] + 1 - p[d];
      if (!set.has(q[0] + gx * (q[1] + gy * q[2]))) return false;
    }
  }
  return true;
}
