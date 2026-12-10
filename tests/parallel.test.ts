/** Multi-threaded K·x (review D1.1): the split into z-layer chunks must be race free and give the same product. */
import { describe, expect, it } from 'vitest';
import { buildLevel, matvec, type Level } from '../src/core/fem';
import { buildHex8 } from '../src/core/hex8';
import { chunkedElastic, chunkNodeLayers, layerChunks } from '../src/core/parallel';

function level(nx: number, ny: number, nz: number, hole = false): Level {
  const w = new Float64Array(nx * ny * nz);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        // an L-shaped body with a gap layer and varying fill, so chunks are uneven
        const inL = i < 3 || k < 4;
        const gap = hole && k === 6;
        if (inL && !gap) w[i + nx * (j + ny * k)] = 0.4 + 0.6 * (((i * 7 + j * 3 + k) % 5) / 4);
      }
  return buildLevel(nx, ny, nz, 0.5, w, buildHex8(0.35).K, 3500, true);
}

describe('layerChunks', () => {
  for (const [name, L] of [['box', level(12, 5, 20)], ['with an empty layer', level(12, 5, 20, true)]] as const) {
    it(`${name}: covers every element once, same-phase chunks share no node layer`, () => {
      for (const parts of [2, 3, 4, 8]) {
        const ch = layerChunks(L, parts)!;
        expect(ch.length % 2).toBe(0);
        expect(ch[0][0]).toBe(0);
        expect(ch[ch.length - 1][1]).toBe(L.nEl);
        for (let j = 1; j < ch.length; j++) expect(ch[j][0]).toBe(ch[j - 1][1]);
        for (const phase of [0, 1]) {
          const layers = ch.filter((_, j) => j % 2 === phase).map((c) => chunkNodeLayers(L, c)).filter((r) => r !== null);
          for (let a = 0; a < layers.length; a++)
            for (let b = a + 1; b < layers.length; b++) expect(layers[a]![1] < layers[b]![0] || layers[b]![1] < layers[a]![0]).toBe(true);
        }
      }
    });
  }

  it('balances the element count', () => {
    const L = level(12, 5, 40);
    const ch = layerChunks(L, 4)!;
    const sizes = ch.map(([a, b]) => b - a);
    expect(Math.max(...sizes)).toBeLessThan(2.2 * (L.nEl / ch.length));
  });

  it('thin levels: fewer participants, or none', () => {
    expect(layerChunks(level(12, 5, 5), 8)!.length).toBe(4);
    expect(layerChunks(level(12, 5, 3), 8)).toBeNull();
  });

  it('the chunked product equals the serial one', () => {
    const L = level(12, 5, 20, true);
    const x = new Float64Array(L.nNodes * 3).map((_, i) => Math.sin(i * 0.37) + 0.1 * (i % 7));
    const y0 = new Float64Array(x.length), y1 = new Float64Array(x.length);
    matvec(L, x, y0);
    chunkedElastic(L, layerChunks(L, 4)!, x, y1);
    let maxErr = 0, maxY = 0;
    for (let i = 0; i < x.length; i++) { maxErr = Math.max(maxErr, Math.abs(y0[i] - y1[i])); maxY = Math.max(maxY, Math.abs(y0[i])); }
    expect(maxErr / maxY).toBeLessThan(1e-12);
  });
});
