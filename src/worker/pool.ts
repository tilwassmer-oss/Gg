/// <reference lib="webworker" />
/**
 * Thread pool for the element loop of K·x (review D1.1) and the element loops of the non-linear solver and the
 * buckling analysis (review P1, see core/nlkernels.ts), used inside the analysis worker.
 *
 * Needs SharedArrayBuffer, i.e. a cross-origin isolated page (COOP/COEP; on GitHub Pages set by public/coi-sw.js).
 * Without it, or if a helper does not start, the solver simply stays on one thread. The analysis worker itself is
 * participant 0; the helpers wait on an Atomics counter and run their chunk of each phase (see core/parallel.ts).
 */
import { kernelFor, type Level, type MatvecPool } from '../core/fem';
import { loopContext, type LoopJob, type LoopRunner, type NLArrays } from '../core/nlkernels';
import { layerChunks } from '../core/parallel';

/** control words in the shared Int32Array; LEVEL holds a level id or JOB_BASE + a job id, OP the job's loop */
export const SEQ = 0, CMD = 1, LEVEL = 2, PHASE = 3, REM = 4, ACK = 5, OP = 6;
/** CMD_PAUSE: leave the wait loop to take new messages (keeps levels and jobs), CMD_STOP: leave and forget them */
export const CMD_RUN = 1, CMD_STOP = 2, CMD_PAUSE = 3;
export const JOB_BASE = 1000;
/** levels with fewer elements stay on one thread (the hand-over costs more than it saves) */
const MIN_ELEMENTS = 6000;
/** a helper that does not answer within this time is treated as lost */
const WAIT_MS = 30_000;

export class ParallelError extends Error {}

export type HelperIn =
  | { type: 'init'; ctrl: Int32Array }
  | { type: 'level'; id: number; en: Int32Array; w: Float64Array | null; X: Float64Array; Y: Float64Array; K1: Float64Array; scale: number; ranges: [number, number][] }
  | { type: 'job'; id: number; job: LoopJob; ranges: [number, number][] | null }
  | { type: 'update'; id: number; arrays: Partial<NLArrays> }
  | { type: 'run' };

type Shareable = Int32Array | Float64Array | Float32Array | Uint8Array;

const shared = <T extends Shareable>(src: T): T => {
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

const isShared = (a: unknown) => !ArrayBuffer.isView(a) || (a as Shareable).buffer instanceof SharedArrayBuffer;

class WorkerPool implements MatvecPool {
  private levels: Level[] = [];
  private running = false;
  private jobs = 0;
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
      // the level works on the shared weights from now on: changed weights (topology optimisation) reach the helpers
      if (w) L.elW = w;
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
    this.start();
  }

  /** Send the helpers into their wait loop and wait until all are there (else a command right after could be missed). */
  private start(): void {
    const { ctrl, helpers } = this;
    Atomics.store(ctrl, CMD, CMD_RUN);
    Atomics.store(ctrl, ACK, 0);
    for (const h of helpers) h.postMessage({ type: 'run' } satisfies HelperIn);
    waitFor(ctrl, ACK, helpers.length);
    this.running = true;
  }

  share<T extends Shareable>(a: T): T {
    return shared(a);
  }

  /** Let the helpers take messages: leave their wait loop (they keep levels and jobs), run `post`, wait for `acks`. */
  private reconfigure(post: () => void, acks: number): void {
    const { ctrl } = this;
    if (this.running) {
      Atomics.store(ctrl, CMD, CMD_PAUSE);
      Atomics.add(ctrl, SEQ, 1);
      Atomics.notify(ctrl, SEQ);
    }
    Atomics.store(ctrl, ACK, 0);
    post();
    waitFor(ctrl, ACK, acks);
    this.start();
  }

  loops(L: Level, job: LoopJob): LoopRunner | null {
    if (L.nEl < MIN_ELEMENTS || !Object.values(job.arrays).every(isShared)) return null;
    const chunks = layerChunks(L, this.threads);
    if (!chunks) return null;
    const { ctrl, helpers } = this;
    const P = chunks.length / 2;
    const id = JOB_BASE + this.jobs++;
    // every helper gets the job (also those without a chunk), so that all of them acknowledge
    this.reconfigure(() => helpers.forEach((h, i) => {
      const p = i + 1;
      const ranges: [number, number][] | null = p < P ? [chunks[2 * p], chunks[2 * p + 1]] : null;
      h.postMessage({ type: 'job', id, job, ranges } satisfies HelperIn);
    }), helpers.length);
    const ctx = loopContext(job);
    const own = [chunks[0], chunks[1]];
    return {
      run: (op) => {
        for (const phase of [0, 1]) {
          Atomics.store(ctrl, LEVEL, id);
          Atomics.store(ctrl, OP, op);
          Atomics.store(ctrl, PHASE, phase);
          Atomics.store(ctrl, REM, P - 1);
          Atomics.add(ctrl, SEQ, 1);
          Atomics.notify(ctrl, SEQ);
          const [a, b] = own[phase];
          if (b > a) ctx.run(op, a, b);
          waitFor(ctrl, REM, 0);
        }
      },
      update: (arrays) => {
        if (!Object.values(arrays).every(isShared)) throw new ParallelError('update with arrays that are not shared');
        this.reconfigure(() => helpers.forEach((h) => h.postMessage({ type: 'update', id, arrays } satisfies HelperIn)), helpers.length);
      },
    };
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
