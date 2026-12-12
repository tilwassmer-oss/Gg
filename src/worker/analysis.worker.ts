/// <reference lib="webworker" />
import { AnalysisError, runAnalysis, runTopology, type AnalysisInput, type AnalysisResult, type RunProgressInfo, type TopologyResult } from '../core/analysis';
import { voxelSurface, type TopoOptions } from '../core/topopt';
import { exactDesign } from '../core/gd/geometry';
import { TAG_KEEP } from '../core/gd/pipeline';
import { loadManifold } from './manifold';
import { createPool, ParallelError } from './pool';

export type PublicResult = Omit<AnalysisResult, 'fe'> & {
  /** threads the solver ran on (absent in older results) */
  threads?: number;
  /** solver profile, ms per part (only when requested, for measurements) */
  prof?: Record<string, number>;
};

/** threads: upper limit for the solver threads (default: the CPU cores, at most 8) */
export type WorkerIn =
  | { type: 'run'; input: AnalysisInput; threads?: number; /** return the solver profile */ profile?: boolean }
  /** generative design: topology optimisation with the same set-up */
  | { type: 'topo'; input: AnalysisInput; topo: TopoOptions; threads?: number };
export type WorkerOut =
  /** info: all live figures so far (merged), see ProgressInfo; threads: solver threads */
  | { type: 'progress'; stage: string; fraction: number; info?: RunProgressInfo & { threads?: number } }
  | { type: 'done'; result: PublicResult }
  | { type: 'topoDone'; result: TopologyResult & { threads?: number } }
  | { type: 'error'; code: string; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (ev: MessageEvent<WorkerIn>) => {
  const msg = ev.data;
  if (msg.type !== 'run' && msg.type !== 'topo') return;
  const cores = Math.min(8, Math.max(1, ctx.navigator?.hardwareConcurrency ?? 1));
  // the pool is started before the (synchronous) analysis: helpers need this thread's event loop to start
  const pool = await createPool(Math.min(cores, msg.threads ?? cores));
  try {
    let last = 0, lastStage = '';
    let info: RunProgressInfo & { threads?: number } = { threads: pool?.threads ?? 1 };
    const progress = (stage: string, fraction: number, more?: RunProgressInfo) => {
      if (more) info = { ...info, ...more };
      const now = performance.now();
      // throttled, but a new stage is always shown; the merged info loses nothing in between
      if (now - last < 80 && fraction < 1 && stage === lastStage) return;
      last = now;
      lastStage = stage;
      ctx.postMessage({ type: 'progress', stage, fraction, info } satisfies WorkerOut);
    };
    if (msg.type === 'topo') {
      // live picture: the projections only when new (they are large compared to the other figures)
      const sendProgress = (stage: string, fraction: number, more?: RunProgressInfo) => {
        if (more?.topoProj) {
          info = { ...info, ...more };
          ctx.postMessage({ type: 'progress', stage, fraction, info } satisfies WorkerOut);
          delete info.topoProj;
          last = performance.now();
          return;
        }
        progress(stage, fraction, more);
      };
      let topo: TopologyResult;
      let threads = pool?.threads ?? 1;
      try {
        topo = runTopology(msg.input, msg.topo, sendProgress, { pool: pool ?? undefined });
      } catch (e) {
        if (!(e instanceof ParallelError)) throw e;
        pool?.close();
        threads = 1;
        info = { ...info, threads: 1 };
        topo = runTopology(msg.input, msg.topo, sendProgress);
      }
      // final mesh: original geometry in the keep zones, keep-free zones cut out (manifold-3d)
      progress('geometry', 0);
      try {
        const M = await loadManifold();
        const keepMask = Float32Array.from(topo.tags, (t) => (t === TAG_KEEP ? 1 : 0));
        const keep = keepMask.some((v) => v > 0) ? voxelSurface(topo.grid, topo.elCell, keepMask, 0.5, 0) : null;
        const av = msg.topo.setup?.avoid ?? { shapes: [], bodies: [] };
        const ex = exactDesign(M, topo.surface, msg.input.mesh, keep, { shapes: av.shapes, bodies: av.bodies.map((b) => b.mesh) }, topo.grid.h);
        topo = { ...topo, surface: ex.surface, geometry: ex.status };
      } catch (e) {
        console.warn('design mesh Boolean failed, iso surface kept:', (e as Error).message);
        topo = { ...topo, geometry: 'failed' };
      }
      progress('geometry', 1);
      ctx.postMessage({ type: 'topoDone', result: { ...topo, threads } } satisfies WorkerOut,
        [topo.rho.buffer, topo.elCell.buffer, topo.surface.positions.buffer, topo.surface.indices.buffer] as ArrayBuffer[]);
      return;
    }
    let res: AnalysisResult;
    let threads = pool?.threads ?? 1;
    const prof: Record<string, number> | undefined = msg.profile ? {} : undefined;
    try {
      res = runAnalysis(msg.input, progress, { pool: pool ?? undefined, prof });
    } catch (e) {
      if (!(e instanceof ParallelError)) throw e;
      console.warn('parallel solver failed, again on one thread:', (e as Error).message);
      // a helper got lost: the same again on one thread
      pool?.close();
      threads = 1;
      info = { ...info, threads: 1 };
      res = runAnalysis(msg.input, progress, { prof });
    }
    const { fe: _fe, ...rest } = res;
    const pub: PublicResult = { ...rest, threads, ...(prof ? { prof } : {}) };
    const d = pub.data;
    const buffers = [d.grid.occ, d.nodes.grid, d.nodes.candidate, d.nodes.sG, d.nodes.uG, d.display.positions, d.display.indices,
      d.display.sG, d.display.uG, ...d.nodes.cases.flatMap((c) => [c.sL, c.uL]), ...d.display.cases.flatMap((c) => [c.sL, c.uL])].map((a) => a.buffer as ArrayBuffer);
    ctx.postMessage({ type: 'done', result: pub } satisfies WorkerOut, [...new Set(buffers)]);
  } catch (e) {
    const code = e instanceof AnalysisError ? e.code : 'generic';
    ctx.postMessage({ type: 'error', code, message: String((e as Error)?.message ?? e) } satisfies WorkerOut);
  } finally {
    pool?.close();
  }
};
