/**
 * Generative design v2, phase 2: design set-up (space, keep / keep-free, symmetry, weights), project format.
 */
import { describe, expect, it } from 'vitest';
import { runTopology } from '../src/core/analysis';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { boxMesh } from '../src/core/mesh';
import { defaultDesignSetup, insideShape, migrateDesignSetup, type DesignSetup } from '../src/core/gd/setup';
import { TAG_KEEP, TAG_VOID } from '../src/core/gd/pipeline';
import { decodeProject, encodeProject, packBinary, type ProjectData } from '../src/app/project';
import { beam, facesWithNormal } from './helpers';

const PLA = DEFAULT_MATERIALS.find((m) => m.id === 'pla')!;
const m = beam(40, 6, 12);
const inp = {
  mesh: m, material: PLA, voxelSize: 1, selfWeight: false,
  fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 5 }],
};
const setup = (patch: Partial<DesignSetup>): DesignSetup => ({ ...defaultDesignSetup(0.4), ...patch });
const ijk = (c: number, nx: number, ny: number) => [c % nx, Math.floor(c / nx) % ny, Math.floor(c / (nx * ny))];

describe('GD v2 set-up: symmetry', () => {
  it('is bit-exact across the chosen plane', () => {
    const r = runTopology(inp, { volume: 0.4, maxIter: 60, setup: setup({ symmetry: [false, true, false] }) }, () => {});
    const { nx, ny } = r.grid;
    const byCell = new Map<number, number>();
    r.elCell.forEach((c, e) => byCell.set(c, e));
    let pairs = 0;
    r.elCell.forEach((c, e) => {
      const [i, j, k] = ijk(c, nx, ny);
      const q = byCell.get(i + nx * (ny - 1 - j + ny * k));
      expect(q).toBeDefined();
      expect(Object.is(r.rho[e], r.rho[q!])).toBe(true);
      pairs++;
    });
    expect(pairs).toBe(r.elCell.length);
    expect(r.hints).not.toContain('symBc');
    expect(r.hints).not.toContain('symUnpaired');
  });

  it('gives a hint if supports and loads are not symmetric', () => {
    // load on the top face only: not symmetric across z
    const top = { ...inp, loads: [{ triangles: facesWithNormal(m, 2, 1), kg: 5 }] };
    const r = runTopology(top, { volume: 0.4, maxIter: 5, setup: setup({ symmetry: [false, false, true] }) }, () => {});
    expect(r.hints).toContain('symBc');
  });
});

describe('GD v2 set-up: keep and keep-free zones', () => {
  it('keeps picked faces solid and keep-free shapes empty', () => {
    const top = facesWithNormal(m, 2, 1);
    const avoid = { kind: 'box' as const, center: [20, 3, 6] as [number, number, number], size: [8, 10, 4] as [number, number, number] };
    const r = runTopology(inp, {
      volume: 0.4, maxIter: 40,
      setup: setup({ keep: { auto: true, autoThickness: null, faces: [{ triangles: top, thickness: 1 }], surface: false }, avoid: { shapes: [avoid], bodies: [] } }),
    }, () => {});
    const { nx, ny, h, origin } = r.grid;
    let nVoid = 0, nTop = 0;
    r.elCell.forEach((c, e) => {
      const [i, j, k] = ijk(c, nx, ny);
      const p: [number, number, number] = [origin[0] + (i + 0.5) * h, origin[1] + (j + 0.5) * h, origin[2] + (k + 0.5) * h];
      if (insideShape(avoid, p)) { expect(r.tags[e]).toBe(TAG_VOID); expect(r.rho[e]).toBe(0); nVoid++; }
      if (r.tags[e] === TAG_KEEP) expect(r.rho[e]).toBe(1);
      if (p[2] > 11 && !insideShape(avoid, p)) { expect(r.tags[e]).toBe(TAG_KEEP); nTop++; }
    });
    expect(nVoid).toBeGreaterThan(0);
    expect(nTop).toBeGreaterThan(100);
    expect(Math.abs(r.volume - 0.4)).toBeLessThan(0.01);
  });

  it('reports a keep-free zone over a support', () => {
    const avoid = { kind: 'box' as const, center: [0, 3, 6] as [number, number, number], size: [3, 10, 20] as [number, number, number] };
    const r = runTopology(inp, { volume: 0.4, maxIter: 3, setup: setup({ avoid: { shapes: [avoid], bodies: [] } }) }, () => {});
    expect(r.hints).toContain('avoidHitsBc');
  });

  it('keeps a thicker zone around supports and loads on request', () => {
    const thin = runTopology(inp, { volume: 0.4, maxIter: 2, setup: setup({}) }, () => {});
    const thick = runTopology(inp, { volume: 0.4, maxIter: 2, setup: setup({ keep: { auto: true, autoThickness: 3, faces: [], surface: false } }) }, () => {});
    const count = (t: Uint8Array) => t.reduce((a, v) => a + (v === TAG_KEEP ? 1 : 0), 0);
    // one layer (x = 0 and x = 40 faces, 6 × 12 each) and three layers
    expect(count(thin.tags)).toBe(2 * 72);
    expect(count(thick.tags)).toBe(2 * 3 * 72);
  });
});

describe('GD v2 set-up: design space', () => {
  it('grows the grid by the margin and refers the share to the whole space', () => {
    const part = runTopology(inp, { volume: 0.4, maxIter: 2, setup: setup({}) }, () => {});
    const ext = runTopology(inp, { volume: 0.4, maxIter: 30, setup: setup({ space: { kind: 'box', offset: 3 } }) }, () => {});
    expect(part.voxels).toBe(40 * 6 * 12);
    expect(ext.voxels).toBe(46 * 12 * 18);
    expect(ext.domainVolume).toBeCloseTo(46 * 12 * 18, 0);
    expect(part.domainVolume).toBeCloseTo(40 * 6 * 12, 0);
    expect(Math.abs(ext.volume - 0.4)).toBeLessThan(0.01);
  });

  it('can be an extra body united with the part', () => {
    const body = boxMesh([10, -10, 0], [30, 0, 12]);
    const r = runTopology(inp, { volume: 0.4, maxIter: 2, setup: setup({ space: { kind: 'body', name: 'b', mesh: body } }) }, () => {});
    expect(r.voxels).toBe(40 * 6 * 12 + 20 * 10 * 12);
  });
});

describe('GD v2 set-up: weights', () => {
  it('weights the load cases', () => {
    const two = { ...inp, loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 5 }, { triangles: facesWithNormal(m, 2, 1), kg: 5, case: 1 }], caseNames: ['a', 'b'] };
    const a = runTopology(two, { volume: 0.4, maxIter: 20, setup: setup({ weights: [1, 0] }) }, () => {});
    const b = runTopology(two, { volume: 0.4, maxIter: 20, setup: setup({ weights: [0, 1] }) }, () => {});
    let diff = 0;
    for (let e = 0; e < a.rho.length; e++) diff += Math.abs(a.rho[e] - b.rho[e]);
    expect(diff / a.rho.length).toBeGreaterThan(0.05);
  });
});

describe('GD v2 set-up: project file and migration', () => {
  it('fills defaults for missing or broken fields (old projects: mode A, automatic keep zone)', () => {
    expect(migrateDesignSetup(undefined)).toEqual(defaultDesignSetup());
    const s = migrateDesignSetup({ volume: 7, rMin: -1, symmetry: [1, 0, 0], space: { kind: 'box', offset: 'x' }, keep: { auto: false } });
    expect(s.volume).toBe(0.95);
    expect(s.rMin).toBeNull();
    expect(s.symmetry).toEqual([true, false, false]);
    expect(s.space).toEqual({ kind: 'box', offset: 5 });
    expect(s.keep.auto).toBe(false);
    expect(s.mode).toBe('stiff');
    expect(s.sfTarget).toBe(2);
    const b = migrateDesignSetup({ mode: 'light', sfTarget: 2.6 });
    expect(b.mode).toBe('light');
    expect(b.sfTarget).toBe(2.6);
    expect(migrateDesignSetup({ mode: 'other', sfTarget: -3 })).toMatchObject({ mode: 'stiff', sfTarget: 1 });
  });

  const base: ProjectData = {
    name: 'beam.stl', mesh: m, bodies: 1, material: PLA, limits: DEFAULT_LIMITS, mode: 'fast', selfWeight: false,
    supports: [{ type: 'fixed', triangles: inp.fixed }], loads: [{ triangles: inp.loads[0].triangles, kg: 5, dir: 'down' }], result: null,
  };

  it('saves and reopens the set-up', async () => {
    const ds = setup({
      volume: 0.25, rMin: 2, weights: [1, 2], symmetry: [false, true, false],
      space: { kind: 'body', name: 'space.stl', mesh: boxMesh([-5, -5, -5], [45, 11, 17]) },
      keep: { auto: true, autoThickness: 2, faces: [{ triangles: [1, 2, 3], thickness: 1.5 }], surface: true },
      avoid: { shapes: [{ kind: 'cyl', center: [20, 3, 6], radius: 2, height: 10, rot: [Math.PI / 2, 0, 0] }], bodies: [{ name: 'bolt', mesh: boxMesh([0, 0, 0], [1, 1, 1]) }] },
    });
    const q = await decodeProject(await encodeProject({ ...base, designSetup: ds }));
    expect(q.designSetup).toEqual(ds);
  });

  it('opens a stage-1 project (version 1) in mode A', async () => {
    const doc = { format: 'breakpoint', version: 1, ...base, supports: base.supports.map((s) => ({ ...s, triangles: Int32Array.from(s.triangles) })), loads: base.loads.map((l) => ({ ...l, triangles: Int32Array.from(l.triangles) })) };
    const gz = new Uint8Array(await new Response(new Blob([packBinary(doc) as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    const q = await decodeProject(gz);
    expect(q.designSetup).toEqual(defaultDesignSetup());
    const r = runTopology({ ...inp, mesh: q.mesh }, { volume: q.designSetup!.volume, maxIter: 20, setup: q.designSetup }, () => {});
    expect(r.method.optimizer).toBe('mma');
    expect(Math.abs(r.volume - 0.4)).toBeLessThan(0.01);
  });
});
