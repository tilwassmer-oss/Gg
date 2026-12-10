/// <reference lib="webworker" />
/**
 * Thread pool for the element loop of K·x (review D1.1), used inside the analysis worker.
 *
 * Needs SharedArrayBuffer, i.e. a cross-origin isolated page (COOP/COEP; on GitHub Pages set by public/coi-sw.js).
 * Without it, or if a helper does not start, the solver simply stays on one thread. The analysis worker itself is
 * participant 0; the helpers wait on an Atomics counter and run their chunk of each phase (see core/parallel.ts).
 */
import { kernelFor, type Level, type MatvecPool } from '../core/fem';
import { layerChunks } from '../core/parallel';

/** control words in the shared Int32Array */
export const SEQ = 0, CMD = 1, LEVEL = 2, PHASE = 3, REM = 4, ACK = 5;
export const CMD_RUN = 1, CMD_STOP = 2;
/** levels with fewer elements stay on one thread (the hand-over costs more than it saves) */
const MIN_ELEMENTS = 6000;
/** a helper that does not answer within this time is treated as lost */
const WAIT_MS = 30_000;

export class ParallelError extends Error {}

export type HelperIn =
  | { type: 'init'; ctrl: Int32Array }
  | { type: 'level'; id: number; en: Int32Array; w: Float64Array | null; X: Float64Array; Y: Float64Array; K1: Float64Array; scale: number; ranges: [number, number][] }
  | { type: 'run' };

const shared = <T extends Int32Array | Float64Array>(src: T): T => {
  const out = new (src.constructor as { new (b: SharedArrayBuffer): T })(new SharedArrayBuffer(src.byteLength));
  out.set(src as never);
  return out;
};

/** Wait until ctrl[i] reaches `want` (or the time is up). */
function waitFor(ctrl: Int32Array, i: number, want: number): void {
  const until = performance.now() + WAIT_MS;
  for (;;) {
    const v = Atomics.load(ctrl, i);
    if (v === want) return;
    const left = until - performance.now();
    if (left <= 0) throw new ParallelError('a solver thread did not answer');
    Atomics.wait(ctrl, i, v, left);
  }
}

class WorkerPool implements MatvecPool {
  private levels: Level[] = [];
  private running = false;
  constructor(private ctrl: Int32Array, private helpers: Worker[]) {}

  get threads(): number {
    return this.helpers.length + 1;
  }

  attach(levels: Level[]): void {
    const { ctrl, helpers } = this;
    Atomics.store(ctrl, ACK, 0);
    let expected = 0;
    levels.forEach((L, id) => {
      if (L.nEl < MIN_ELEMENTS) return;
      const chunks = layerChunks(L, this.threads);
      if (!chunks) return;
      const P = chunks.length / 2;
      const en = shared(L.elNodes), w = L.elW ? shared(L.elW) : null;
      const X = new Float64Array(new SharedArrayBuffer(L.nNodes * 24)), Y = new Float64Array(new SharedArrayBuffer(L.nNodes * 24));
      for (let p = 1; p < P; p++) {
        helpers[p - 1].postMessage({ type: 'level', id, en, w, X, Y, K1: L.K1, scale: L.scale, ranges: [chunks[2 * p], chunks[2 * p + 1]] } satisfies HelperIn);
        expected++;
      }
      const kern = kernelFor(L.K1);
      const own = [chunks[0], chunks[1]];
      L.par = (x, y) => {
        X.set(x);
        Y.fill(0);
        for (const phase of [0, 1]) {
          Atomics.store(ctrl, LEVEL, id);
          Atomics.store(ctrl, PHASE, phase);
          Atomics.store(ctrl, REM, P - 1);
          Atomics.add(ctrl, SEQ, 1);
          Atomics.notify(ctrl, SEQ);
          const [a, b] = own[phase];
          if (b > a) kern(en.subarray(a * 8, b * 8), w ? w.subarray(a, b) : null, b - a, L.scale, X, Y);
          waitFor(ctrl, REM, 0);
        }
        y.set(Y);
      };
      this.levels.push(L);
    });
    if (!this.levels.length) return;
    try {
      waitFor(ctrl, ACK, expected);
    } catch {
      this.release();
      return; // helpers did not take their levels: stay on one thread
    }
    Atomics.store(ctrl, CMD, CMD_RUN);
    for (const h of helpers) h.postMessage({ type: 'run' } satisfies HelperIn);
    this.running = true;
  }

  release(): void {
    for (const L of this.levels) delete L.par;
    this.levels = [];
    if (this.running) {
      Atomics.store(this.ctrl, CMD, CMD_STOP);
      Atomics.add(this.ctrl, SEQ, 1);
      Atomics.notify(this.ctrl, SEQ);
      this.running = false;
    }
  }

  close(): void {
    this.release();
    for (const h of this.helpers) h.terminate();
  }
}

/** Start `threads − 1` helpers; null if threads are not available here. */
export async function createPool(threads: number): Promise<(MatvecPool & { close(): void }) | null> {
  const g = globalThis as unknown as { crossOriginIsolated?: boolean };
  if (threads < 2 || typeof SharedArrayBuffer === 'undefined' || !g.crossOriginIsolated || typeof Worker === 'undefined') return null;
  const ctrl = new Int32Array(new SharedArrayBuffer(32));
  const helpers: Worker[] = [];
  try {
    for (let i = 0; i < threads - 1; i++) helpers.push(new Worker(new URL('./matvec.worker.ts', import.meta.url), { type: 'module' }));
    await Promise.all(helpers.map((h) => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('helper did not start')), 10_000);
      h.onmessage = (e) => { if (e.data?.type === 'ready') { clearTimeout(timer); resolve(); } };
      h.onerror = (e) => { clearTimeout(timer); reject(e); };
      h.postMessage({ type: 'init', ctrl } satisfies HelperIn);
    })));
  } catch {
    for (const h of helpers) h.terminate();
    return null;
  }
  return new WorkerPool(ctrl, helpers);
}
