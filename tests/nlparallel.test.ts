/**
 * Element loops of the non-linear solver and of the buckling analysis split like on the solver pool (review P1):
 * a pool stand-in runs the chunks of each phase one after the other on this thread – the summation order of the
 * parallel version. Results must agree with the plain loop up to round-off, including the growth of the plastic
 * slots (MatvecPool.loops → LoopRunner.update).
 */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import type { Level, MatvecPool } from '../src/core/fem';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { loopContext, type LoopJob, type LoopRunner } from '../src/core/nlkernels';
import { layerChunks } from '../src/core/parallel';
import { beam, facesWithNormal } from './helpers';

class ChunkPool implements MatvecPool {
  readonly threads = 3;
  jobs = 0;
  updates = 0;
  attach(): void {}
  release(): void {}
  share<T>(a: T): T {
    return a;
  }
  loops(L: Level, job: LoopJob): LoopRunner | null {
    const chunks = layerChunks(L, this.threads);
    if (!chunks) return null;
    this.jobs++;
    const ctx = loopContext(job);
    return {
      run: (op) => {
        for (const phase of [0, 1])
          for (let j = phase; j < chunks.length; j += 2) if (chunks[j][1] > chunks[j][0]) ctx.run(op, chunks[j][0], chunks[j][1]);
      },
      update: (arrays) => {
        this.updates++;
        Object.assign(job.arrays, arrays);
      },
    };
  }
}

const S235 = DEFAULT_MATERIALS.find((m) => m.id === 's235')!;

describe('non-linear element loops in chunks (as on the pool)', () => {
  it('same failure load, curve and buckling factor as on one thread', () => {
    const m = beam(40, 6, 6);
    const input = {
      mesh: m, material: S235, voxelSize: 1, selfWeight: false, buckling: true,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 100, dir: [1, 0, 0] as [number, number, number] }],
      nonlinear: { plastic: true, geometric: true },
    };
    const one = runAnalysis(input).data;
    const pool = new ChunkPool();
    const par = runAnalysis(input, () => {}, { pool }).data;
    expect(pool.jobs).toBe(2); // buckling and the non-linear analysis
    expect(pool.updates).toBeGreaterThan(0); // the whole bar yields: more than the initial 256 slots
    const a = one.nonlinear!, b = par.nonlinear!;
    expect(b.failure).toBe(a.failure);
    expect(Math.abs(b.failFactor! / a.failFactor! - 1)).toBeLessThan(1e-6);
    expect(b.curve.length).toBe(a.curve.length);
    for (let i = 0; i < a.curve.length; i++) expect(Math.abs(b.curve[i].maxPeeq - a.curve[i].maxPeeq)).toBeLessThan(1e-6 + 1e-6 * a.curve[i].maxPeeq);
    // tension: no buckling load, but the loop ran
    expect(par.buckling!.cases[0]?.factor ?? null).toBe(one.buckling!.cases[0]?.factor ?? null);
  }, 300000);

  it('compressed column: the same buckling factor', () => {
    const m = beam(60, 4, 4);
    const input = {
      mesh: m, material: S235, voxelSize: 1, selfWeight: false, buckling: true,
      fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 10, dir: [-1, 0, 0] as [number, number, number] }],
    };
    const one = runAnalysis(input).data.buckling!.cases[0]!.factor!;
    const par = runAnalysis(input, () => {}, { pool: new ChunkPool() }).data.buckling!.cases[0]!.factor!;
    expect(Math.abs(par / one - 1)).toBeLessThan(1e-6);
  }, 120000);
});
