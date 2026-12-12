/**
 * Generative design v2, phase 4: iso surface (2× sampled, marching tetrahedra), Taubin smoothing, the Boolean with
 * the original in keep zones and keep-free shapes (manifold-3d), 3MF package.
 */
import { describe, expect, it } from 'vitest';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import Module from 'manifold-3d';
import { exactDesign, isoSurface, taubin, type Surface } from '../src/core/gd/geometry';
import { crc32, make3mf } from '../src/core/gd/threemf';
import { voxelSurface } from '../src/core/topopt';

/** every directed edge once and its reverse once: closed and consistently oriented */
function closedOriented(s: Surface): boolean {
  const e = new Map<string, number>();
  const ix = s.indices;
  for (let t = 0; t < ix.length; t += 3) for (let a = 0; a < 3; a++) {
    const k = `${ix[t + a]}_${ix[t + (a + 1) % 3]}`;
    e.set(k, (e.get(k) ?? 0) + 1);
  }
  for (const [k, n] of e) {
    if (n !== 1) return false;
    const [a, b] = k.split('_');
    if (e.get(`${b}_${a}`) !== 1) return false;
  }
  return true;
}

function volume(s: Surface): number {
  const p = s.positions, ix = s.indices;
  let v = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/** densities 1 inside a sphere (radius R cells, centre of an n³ grid), 0 outside; h = 1 */
function sphereField(n: number, R: number) {
  const elCell = Int32Array.from({ length: n * n * n }, (_, i) => i);
  const rho = new Float64Array(n * n * n);
  const c = n / 2;
  for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const d = Math.hypot(i + 0.5 - c, j + 0.5 - c, k + 0.5 - c);
    rho[i + n * (j + n * k)] = Math.min(1, Math.max(0, R + 0.5 - d));
  }
  return { grid: { nx: n, ny: n, nz: n, h: 1, origin: [0, 0, 0] as [number, number, number] }, elCell, rho };
}

describe('GD v2 geometry: iso surface and smoothing', () => {
  it('gives a closed, outward-oriented surface of the right volume', () => {
    const { grid, elCell, rho } = sphereField(16, 5);
    const s = isoSurface(grid, elCell, rho, 0.5, 2);
    expect(s.indices.length).toBeGreaterThan(0);
    expect(closedOriented(s)).toBe(true);
    const v = volume(s), ref = (4 / 3) * Math.PI * 125;
    expect(v).toBeGreaterThan(0);
    expect(Math.abs(v / ref - 1)).toBeLessThan(0.05);
  });

  it('the volume-preserving level keeps thin diagonal members and encloses the solid cells', () => {
    // a one-cell-thick diagonal staircase in a plate of 3 cells (the 0.5 level pinches it at every step)
    const n = 12, nz = 3;
    const elCell = Int32Array.from({ length: n * n * nz }, (_, i) => i);
    const rho = new Float64Array(n * n * nz);
    for (let k = 0; k < nz; k++) for (let i = 0; i < n; i++) rho[i + n * (i + n * k)] = 1;
    const grid = { nx: n, ny: n, nz, h: 1, origin: [0, 0, 0] };
    const half = isoSurface(grid, elCell, rho, 0.5, 2), vol = isoSurface(grid, elCell, rho, 'volume', 2);
    expect(closedOriented(vol)).toBe(true);
    expect(volume(half)).toBeLessThan(0.8 * n * nz);
    expect(Math.abs(volume(vol) / (n * nz) - 1)).toBeLessThan(0.05);
  });

  it('a block at the border of the grid is closed too (padding)', () => {
    const s = isoSurface({ nx: 2, ny: 2, nz: 2, h: 2, origin: [0, 0, 0] }, Int32Array.from({ length: 8 }, (_, i) => i), new Float64Array(8).fill(1), 0.5, 2);
    expect(closedOriented(s)).toBe(true);
    expect(volume(s)).toBeGreaterThan(0);
  });

  it('Taubin keeps pinned vertices, the topology and (nearly) the volume', () => {
    const { grid, elCell, rho } = sphereField(16, 5);
    const s = isoSurface(grid, elCell, rho, 0.5, 2);
    const t = taubin(s, 10, 0.5, -0.53, (x) => x < 6);
    expect(t.indices).toBe(s.indices);
    for (let v = 0; v < s.positions.length; v += 3) if (s.positions[v] < 6) expect(t.positions[v]).toBe(s.positions[v]);
    expect(Math.abs(volume(t) / volume(s) - 1)).toBeLessThan(0.02);
  });
});

describe('GD v2 geometry: Boolean with the original (manifold-3d)', async () => {
  const M = await Module();
  M.setup();
  // original: block 20 × 10 × 10 mm with a hole r = 3 mm along z at (5, 5)
  const block = M.Manifold.cube([20, 10, 10]);
  const hole = M.Manifold.cylinder(12, 3, 3, 64).translate([5, 5, -1]);
  const part = block.subtract(hole);
  const pm = part.getMesh();
  const original = { positions: pm.vertProperties, indices: pm.triVerts };
  // optimised densities: solid everywhere in the block, also where the hole is (the grid does not see it)
  const grid = { nx: 20, ny: 10, nz: 10, h: 1, origin: [0, 0, 0] as [number, number, number] };
  const n = 2000;
  const elCell = Int32Array.from({ length: n }, (_, i) => i);
  const rho = new Float64Array(n).fill(1);
  const iso = isoSurface(grid, elCell, rho, 0.5, 2);
  // keep zone: the left half (x < 10)
  const keepMask = Float32Array.from({ length: n }, (_, c) => (c % 20 < 10 ? 1 : 0));
  const keep = voxelSurface(grid, elCell, keepMask, 0.5, 0);

  it('the keep zone is the original exactly (hole and faces), the result a closed solid', () => {
    const r = exactDesign(M, iso, original, keep, { shapes: [], bodies: [] }, grid.h);
    expect(r.status).toBe('exact');
    expect(closedOriented(r.surface)).toBe(true);
    const p = r.surface.positions;
    let onWall = 0;
    for (let v = 0; v < p.length; v += 3) {
      const d = Math.hypot(p[v] - 5, p[v + 1] - 5);
      expect(d).toBeGreaterThan(3 - 1e-3); // nothing inside the hole
      if (Math.abs(d - 3) < 1e-4) onWall++;
    }
    expect(onWall).toBeGreaterThan(32);
    // left half exact (1000 − π·9·10), right half: the iso surface of a solid block ≈ 1000 minus its rounded edges
    const v = volume(r.surface);
    const left = 1000 - Math.PI * 90;
    expect(v).toBeGreaterThan(left + 900);
    expect(v).toBeLessThan(left + 1000);
  });

  it('keep-free shapes are cut out exactly', () => {
    const a = exactDesign(M, iso, original, keep, { shapes: [], bodies: [] }, grid.h);
    const b = exactDesign(M, iso, original, keep, { shapes: [{ kind: 'box', center: [15, 5, 5], size: [2, 2, 20], rot: [0, 0, 0] }], bodies: [] }, grid.h);
    expect(b.status).toBe('exact');
    // the iso surface of the solid block is ~0.1 mm inside its faces: the cut takes 2 × 2 × (10 − ε)
    const dv = volume(a.surface) - volume(b.surface);
    expect(dv).toBeGreaterThan(38);
    expect(dv).toBeLessThanOrEqual(40.01);
    const p = b.surface.positions;
    let onCut = 0;
    for (let v = 0; v < p.length; v += 3) {
      const inX = p[v] > 14 + 1e-4 && p[v] < 16 - 1e-4, inY = p[v + 1] > 4 + 1e-4 && p[v + 1] < 6 - 1e-4;
      expect(inX && inY).toBe(false);
      if ((Math.abs(p[v] - 14) < 1e-4 || Math.abs(p[v] - 16) < 1e-4) && p[v + 1] >= 4 - 1e-4 && p[v + 1] <= 6 + 1e-4) onCut++;
    }
    expect(onCut).toBeGreaterThanOrEqual(4);
  });

  it('falls back to the iso surface when the original is not a closed solid', () => {
    const open = { positions: original.positions, indices: original.indices.slice(0, original.indices.length - 3) };
    const r = exactDesign(M, iso, open, keep, { shapes: [], bodies: [] }, grid.h);
    expect(r.status).toBe('noOriginal');
    expect(closedOriented(r.surface)).toBe(true);
  });
});

describe('GD v2 geometry: 3MF package', () => {
  /** files of a ZIP from its central directory */
  function unzip(z: Uint8Array) {
    const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
    let e = z.length - 22;
    expect(dv.getUint32(e, true)).toBe(0x06054b50);
    const count = dv.getUint16(e + 10, true);
    let o = dv.getUint32(e + 16, true);
    const out: Record<string, Uint8Array> = {};
    for (let f = 0; f < count; f++) {
      expect(dv.getUint32(o, true)).toBe(0x02014b50);
      const method = dv.getUint16(o + 10, true), crc = dv.getUint32(o + 16, true), csize = dv.getUint32(o + 20, true), usize = dv.getUint32(o + 24, true);
      const nl = dv.getUint16(o + 28, true), loc = dv.getUint32(o + 42, true);
      const name = new TextDecoder().decode(z.subarray(o + 46, o + 46 + nl));
      const lnl = dv.getUint16(loc + 26, true), lex = dv.getUint16(loc + 28, true);
      const body = z.subarray(loc + 30 + lnl + lex, loc + 30 + lnl + lex + csize);
      const data = method === 8 ? new Uint8Array(inflateRawSync(body)) : body;
      expect(data.length).toBe(usize);
      expect(crc32(data)).toBe(crc);
      out[name] = data;
      o += 46 + nl + dv.getUint16(o + 30, true) + dv.getUint16(o + 32, true);
    }
    return out;
  }

  const s: Surface = { positions: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1), indices: Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3) };

  it('CRC-32 of a known string', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  for (const [name, deflate] of [['stored', undefined], ['deflated', async (d: Uint8Array) => new Uint8Array(deflateRawSync(d))]] as const) {
    it(`a valid package (${name})`, async () => {
      const z = await make3mf(s, 'test <part>', deflate);
      const files = unzip(z);
      expect(Object.keys(files).sort()).toEqual(['3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels']);
      const xml = new TextDecoder().decode(files['3D/3dmodel.model']);
      expect(xml.match(/<vertex /g)?.length).toBe(4);
      expect(xml.match(/<triangle /g)?.length).toBe(4);
      expect(xml).toContain('unit="millimeter"');
      expect(xml).toContain('test &#60;part&#62;');
    });
  }
});
