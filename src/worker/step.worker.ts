/// <reference lib="webworker" />
// STEP import via occt-import-js (OpenCascade compiled to WebAssembly), loaded lazily.
import occtimportjs from 'occt-import-js';
import wasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

export type StepIn = { buffer: ArrayBuffer };
export type StepOut = { ok: true; soup: Float32Array; bodies: number } | { ok: false; message: string };

ctx.onmessage = async (ev: MessageEvent<StepIn>) => {
  try {
    const occt = await occtimportjs({ locateFile: () => wasmUrl });
    const res = occt.ReadStepFile(new Uint8Array(ev.data.buffer), {
      linearUnit: 'millimeter',
      linearDeflectionType: 'bounding_box_ratio',
      linearDeflection: 0.0005,
      angularDeflection: 0.3,
    });
    if (!res.success) throw new Error('STEP');
    const tris: number[] = [];
    for (const m of res.meshes) {
      const pos: ArrayLike<number> = m.attributes.position.array;
      const idx: ArrayLike<number> = m.index.array;
      for (let i = 0; i < idx.length; i++) {
        const v = idx[i] * 3;
        tris.push(pos[v], pos[v + 1], pos[v + 2]);
      }
    }
    const soup = new Float32Array(tris);
    ctx.postMessage({ ok: true, soup, bodies: res.meshes.length } satisfies StepOut, [soup.buffer]);
  } catch (e) {
    ctx.postMessage({ ok: false, message: String((e as Error)?.message ?? e) } satisfies StepOut);
  }
};
