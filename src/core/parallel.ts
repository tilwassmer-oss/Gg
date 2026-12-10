/**
 * Splitting the element loop of K·x over threads (review D1.1).
 *
 * The elements of a level are stored layer by layer in z (see buildLevel). The layers are grouped into 2·P blocks of
 * about equal element count; participant p computes block 2p in phase 0 and block 2p + 1 in phase 1. Two blocks of the
 * same phase are separated by at least one layer, so they never write the same node: no locks are needed, only a
 * barrier between the phases.
 */
import { kernelFor, type Level } from './fem';

/** element index range [from, to) */
export type Chunk = [number, number];

/** Range of z layers [first, last) covered by the elements of a level, with the element index where each layer starts. */
function layerStarts(L: Level): Int32Array {
  const per = L.nx * L.ny;
  const start = new Int32Array(L.nz + 1);
  let e = 0;
  for (let k = 0; k < L.nz; k++) {
    start[k] = e;
    while (e < L.nEl && Math.floor(L.elCell[e] / per) === k) e++;
  }
  start[L.nz] = L.nEl;
  if (e !== L.nEl) throw new Error('layerChunks: elements are not ordered by z layer');
  return start;
}

/**
 * 2·P element chunks for at most `parts` participants (P may be smaller for thin levels), or null if fewer than two
 * participants would get work.
 */
export function layerChunks(L: Level, parts: number): Chunk[] | null {
  const P = Math.min(parts, Math.floor(L.nz / 2));
  if (P < 2) return null;
  const start = layerStarts(L);
  const n = 2 * P;
  // layer boundaries b_0 = 0 < b_1 < … < b_n = nz, each block at least one layer, cut near equal element counts
  const b = [0];
  for (let j = 1; j < n; j++) {
    const target = (j * L.nEl) / n;
    let k = b[j - 1] + 1;
    while (k < L.nz - (n - j) && start[k] < target) k++;
    b.push(k);
  }
  b.push(L.nz);
  const chunks: Chunk[] = [];
  for (let j = 0; j < n; j++) chunks.push([start[b[j]], start[b[j + 1]]]);
  return chunks;
}

/** z-layer range of the nodes written by a chunk (for tests): [kMin, kMax] of the element layers + 1. */
export function chunkNodeLayers(L: Level, [a, b]: Chunk): [number, number] | null {
  if (b <= a) return null;
  const per = L.nx * L.ny;
  return [Math.floor(L.elCell[a] / per), Math.floor(L.elCell[b - 1] / per) + 1];
}

/** y = K_el x by chunks, phase 0 then phase 1 – the order of the parallel version, run on one thread (for tests). */
export function chunkedElastic(L: Level, chunks: Chunk[], x: Float64Array, y: Float64Array): void {
  y.fill(0);
  const kern = kernelFor(L.K1);
  for (const phase of [0, 1])
    for (let j = phase; j < chunks.length; j += 2) {
      const [a, b] = chunks[j];
      if (b > a) kern(L.elNodes.subarray(a * 8, b * 8), L.elW ? L.elW.subarray(a, b) : null, b - a, L.scale, x, y);
    }
}
