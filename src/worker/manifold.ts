/** manifold-3d (WASM, Apache-2.0), loaded only when a design mesh is finished: kept out of the main bundle */
import type { ManifoldToplevel } from 'manifold-3d';

let mod: Promise<ManifoldToplevel> | null = null;

export function loadManifold(): Promise<ManifoldToplevel> {
  mod ??= (async () => {
    const [{ default: Module }, { default: wasmUrl }] = await Promise.all([import('manifold-3d'), import('manifold-3d/manifold.wasm?url')]);
    const m = await Module({ locateFile: () => wasmUrl });
    m.setup();
    return m;
  })();
  return mod;
}
