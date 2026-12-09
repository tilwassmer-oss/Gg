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
    ctx.postMessage({ type: 'done', result: pub } satisfies WorkerOut, [pub.vertexStress.buffer, pub.vertexDisp.buffer, pub.displayPositions.buffer]);
  } catch (e) {
    const code = e instanceof AnalysisError ? e.code : 'generic';
    ctx.postMessage({ type: 'error', code, message: String((e as Error)?.message ?? e) } satisfies WorkerOut);
  }
};
