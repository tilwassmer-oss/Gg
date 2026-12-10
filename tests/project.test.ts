import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { evaluateScenario } from '../src/core/whatif';
import { decodeProject, encodeProject, packBinary, ProjectError, unpackBinary, type ProjectData } from '../src/app/project';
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
});
