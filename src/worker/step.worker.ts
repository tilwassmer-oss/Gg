/// <reference lib="webworker" />
// STEP import via occt-import-js (OpenCascade compiled to WebAssembly), loaded lazily.
import occtimportjs from 'occt-import-js';
import wasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

export type StepIn = { buffer: ArrayBuffer };
export type StepOut = { ok: true; parts: { name: string; soup: Float32Array }[] } | { ok: false; message: string };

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
    const parts: { name: string; soup: Float32Array }[] = [];
    res.meshes.forEach((m: { name?: string; attributes: { position: { array: ArrayLike<number> } }; index: { array: ArrayLike<number> } }, i: number) => {
      const pos = m.attributes.position.array;
      const idx = m.index.array;
      const soup = new Float32Array(idx.length * 3);
      for (let q = 0; q < idx.length; q++) {
        const v = idx[q] * 3;
        soup[q * 3] = pos[v]; soup[q * 3 + 1] = pos[v + 1]; soup[q * 3 + 2] = pos[v + 2];
      }
      parts.push({ name: m.name || `#${i + 1}`, soup });
    });
    ctx.postMessage({ ok: true, parts } satisfies StepOut, parts.map((p) => p.soup.buffer));
  } catch (e) {
    ctx.postMessage({ ok: false, message: String((e as Error)?.message ?? e) } satisfies StepOut);
  }
};
