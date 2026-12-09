/// <reference lib="webworker" />
import { AnalysisError, runAnalysis, type AnalysisInput, type AnalysisResult } from '../core/analysis';

export type PublicResult = Omit<AnalysisResult, 'fe'>;

export type WorkerIn = { type: 'run'; input: AnalysisInput };
export type WorkerOut =
  | { type: 'progress'; stage: string; fraction: number }
  | { type: 'done'; result: PublicResult }
  | { type: 'error'; code: string; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<WorkerIn>) => {
  const msg = ev.data;
  if (msg.type !== 'run') return;
  try {
    let last = 0;
    const res = runAnalysis(msg.input, (stage, fraction) => {
      const now = performance.now();
      if (now - last < 80 && fraction < 1) return;
      last = now;
      ctx.postMessage({ type: 'progress', stage, fraction } satisfies WorkerOut);
    });
    const { fe: _fe, ...pub } = res;
    const d = pub.data;
    const buffers = [d.grid.occ, d.nodes.grid, d.nodes.candidate, d.nodes.sG, d.nodes.uG, d.display.positions, d.display.indices,
      d.display.sG, d.display.uG, ...d.nodes.cases.flatMap((c) => [c.sL, c.uL]), ...d.display.cases.flatMap((c) => [c.sL, c.uL])].map((a) => a.buffer as ArrayBuffer);
    ctx.postMessage({ type: 'done', result: pub } satisfies WorkerOut, [...new Set(buffers)]);
  } catch (e) {
    const code = e instanceof AnalysisError ? e.code : 'generic';
    ctx.postMessage({ type: 'error', code, message: String((e as Error)?.message ?? e) } satisfies WorkerOut);
  }
};
