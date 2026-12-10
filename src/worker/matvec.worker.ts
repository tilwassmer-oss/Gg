/// <reference lib="webworker" />
/** Helper thread of the solver pool (see pool.ts): runs its chunk of the element loop of K·x for each phase. */
import { kernelFor } from '../core/fem';
import { ACK, CMD, CMD_STOP, LEVEL, PHASE, REM, SEQ, type HelperIn } from './pool';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let ctrl: Int32Array;
const levels = new Map<number, Extract<HelperIn, { type: 'level' }> & { kern: ReturnType<typeof kernelFor> }>();

ctx.onmessage = (e: MessageEvent<HelperIn>) => {
  const m = e.data;
  if (m.type === 'init') {
    ctrl = m.ctrl;
    ctx.postMessage({ type: 'ready' });
  } else if (m.type === 'level') {
    levels.set(m.id, { ...m, kern: kernelFor(m.K1) });
    Atomics.add(ctrl, ACK, 1);
    Atomics.notify(ctrl, ACK);
  } else if (m.type === 'run') {
    loop();
  }
};

/** Blocks this thread until the pool is released; the event loop is not needed meanwhile. */
function loop(): void {
  let seen = Atomics.load(ctrl, SEQ);
  for (;;) {
    Atomics.wait(ctrl, SEQ, seen);
    seen = Atomics.load(ctrl, SEQ);
    if (Atomics.load(ctrl, CMD) === CMD_STOP) break;
    const L = levels.get(Atomics.load(ctrl, LEVEL));
    if (!L) continue; // this helper has no chunk on that level
    const [a, b] = L.ranges[Atomics.load(ctrl, PHASE)];
    if (b > a) L.kern(L.en.subarray(a * 8, b * 8), L.w ? L.w.subarray(a, b) : null, b - a, L.scale, L.X, L.Y);
    if (Atomics.sub(ctrl, REM, 1) === 1) Atomics.notify(ctrl, REM);
  }
  levels.clear();
}
