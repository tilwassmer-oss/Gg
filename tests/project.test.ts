import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { evaluateScenario } from '../src/core/whatif';
import { decodeProject, encodeProject, migrateStudy, packBinary, ProjectError, unpackBinary, type ProjectData, type ProjectVariant } from '../src/app/project';
import { quantize } from '../src/core/gd/study';
import { beam, facesWithNormal } from './helpers';

describe('project file', () => {
  it('binary packing round trip keeps typed arrays bit-identical', () => {
    const obj = { a: new Float64Array([1.5, -2, Math.PI]), b: [new Uint8Array([1, 2, 3]), new Int32Array([-7])], c: 'x', inf: Infinity, n: null };
    const back = unpackBinary(packBinary(obj)) as typeof obj;
    expect(back.a).toEqual(obj.a);
    expect(back.a).toBeInstanceOf(Float64Array);
    expect(back.b[0]).toEqual(obj.b[0]);
    expect(back.b[1]).toEqual(obj.b[1]);
    expect(back.inf).toBe(Infinity);
    expect(back.n).toBeNull();
  });

  it('saves and reopens a project with its result (no recomputation needed)', async () => {
    const m = beam(60, 10, 10);
    const sup = facesWithNormal(m, 0, -1), ld = facesWithNormal(m, 0, 1);
    const r = runAnalysis({ mesh: m, material: DEFAULT_MATERIALS[0], mode: 'fast', selfWeight: true, fixed: sup, loads: [{ triangles: ld, kg: 2 }] });
    const { fe: _fe, ...pub } = r;
    const p: ProjectData = {
      name: 'beam.stl', mesh: m, bodies: 1, material: DEFAULT_MATERIALS[0], limits: DEFAULT_LIMITS, mode: 'fast', selfWeight: true,
      supports: [{ type: 'fixed', triangles: sup, axes: [true, false, true], bed: 'steel' }], loads: [{ triangles: ld, kg: 2, dir: 'down', via: 'alu' }], result: pub,
    };
    const bytes = await encodeProject(p);
    const q = await decodeProject(bytes);
    expect(q.mesh.positions).toEqual(m.positions);
    expect(q.mesh.indices).toEqual(m.indices);
    expect(q.supports).toEqual(p.supports);
    expect(q.loads).toEqual(p.loads);
    expect(q.result!.data.display.sG).toEqual(pub.data.display.sG);
    expect(q.result!.holdsKg).toBe(pub.holdsKg);
    const ev = evaluateScenario(q.result!.data, { kg: 2, material: DEFAULT_MATERIALS[0], limits: DEFAULT_LIMITS });
    expect(ev.maxStress).toBe(r.maxStress);
  });

  it('rejects foreign files', async () => {
    await expect(decodeProject(new Uint8Array([1, 2, 3, 4]))).rejects.toBeInstanceOf(ProjectError);
  });
  it('keeps a variant study (version 3) and opens older files without one', async () => {
    const m = beam(20, 10, 10);
    const base: ProjectData = { name: 'b', mesh: m, bodies: 1, material: DEFAULT_MATERIALS[0], limits: DEFAULT_LIMITS, mode: 'fast', selfWeight: false, supports: [], loads: [], result: null };
    // a project without study (as written by version 2) has none after reading
    expect((await decodeProject(await encodeProject(base))).study).toBeUndefined();
    const n = 8;
    const rho = Float32Array.from({ length: n }, (_, i) => i / (n - 1));
    const v: ProjectVariant = {
      params: { mode: 'stiff', value: 0.25, rMin: null, material: 'pla' }, materialName: 'PLA', state: 'done', massG: 3.2, stiff: 0.8, sf: 2.4,
      stored: {
        volume: 0.25, sfTarget: 2,
        res: {
          grid: { nx: 2, ny: 2, nz: 2, h: 1, origin: [0, 0, 0] }, elCell: Int32Array.from({ length: n }, (_, i) => i), tags: new Uint8Array(n).fill(1),
          rhoQ: quantize(rho), target: 0.25, volume: 0.25, volumeSolid: 0.25, compliance0: 1, compliance: 1.25, history: [], mode: 'stiff', iterations: 10,
          converged: true, method: { optimizer: 'mma', filter: 'gauss', rMin: 1, projection: true, betaEnd: 16, eta: 0.5 }, voxels: n, voxelSize: 1,
          solidVolume: 8, massG: 10, seconds: 1, hints: [], domainVolume: 8, domainMassG: 10,
        },
      },
    };
    const bad = { ...v, params: { ...v.params, mode: 'x' } } as unknown as ProjectVariant;
    const broken: ProjectVariant = { ...v, stored: { ...v.stored!, res: { ...v.stored!.res, rhoQ: new Uint8Array(3) } } };
    const q = await decodeProject(await encodeProject({ ...base, study: [v, bad, broken, { ...v, state: 'queued', stored: undefined }] }));
    expect(q.study).toHaveLength(3);
    expect(q.study![0].stored!.res.rhoQ).toEqual(v.stored!.res.rhoQ);
    expect(q.study![0].sf).toBe(2.4);
    // densities that do not fit the grid: the variant stays listed but can no longer be opened
    expect(q.study![1].state).toBe('failed');
    expect(q.study![1].stored).toBeUndefined();
    expect(q.study![2].state).toBe('queued');
    expect(migrateStudy('nope')).toBeUndefined();
  });
});
