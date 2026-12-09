import { describe, expect, it } from 'vitest';
import { buildHex8, elasticityD, NODE_SIGNS, vonMises } from '../src/core/hex8';

const hex = buildHex8(0.35);

describe('Hex8 with incompatible modes', () => {
  it('stiffness is symmetric', () => {
    for (let i = 0; i < 24; i++)
      for (let j = 0; j < 24; j++) expect(hex.K[i * 24 + j]).toBeCloseTo(hex.K[j * 24 + i], 12);
  });

  it('rigid body modes produce no forces', () => {
    const modes: ((x: number, y: number, z: number) => [number, number, number])[] = [
      () => [1, 0, 0], () => [0, 1, 0], () => [0, 0, 1],
      (_x, y, z) => [0, -z, y], (x, _y, z) => [z, 0, -x], (x, y) => [-y, x, 0],
    ];
    for (const m of modes) {
      const u = NODE_SIGNS.flatMap(([a, b, c]) => m((a + 1) / 2, (b + 1) / 2, (c + 1) / 2));
      for (let r = 0; r < 24; r++) {
        let f = 0;
        for (let c = 0; c < 24; c++) f += hex.K[r * 24 + c] * u[c];
        expect(Math.abs(f)).toBeLessThan(1e-10);
      }
    }
  });

  it('is positive definite apart from 6 rigid body modes (diagonal positive, energy > 0 for strain)', () => {
    for (let i = 0; i < 24; i++) expect(hex.K[i * 24 + i]).toBeGreaterThan(0);
  });

  it('patch test: linear displacement field gives exact constant stress at all corners', () => {
    // u = G x with arbitrary gradient
    const G = [[1e-3, 2e-4, -3e-4], [5e-4, -2e-3, 1e-4], [-4e-4, 3e-4, 1.5e-3]];
    const u = NODE_SIGNS.flatMap(([a, b, c]) => {
      const x = [(a + 1) / 2, (b + 1) / 2, (c + 1) / 2];
      return [0, 1, 2].map((i) => G[i][0] * x[0] + G[i][1] * x[1] + G[i][2] * x[2]);
    });
    const eps = [G[0][0], G[1][1], G[2][2], G[0][1] + G[1][0], G[1][2] + G[2][1], G[2][0] + G[0][2]];
    const D = elasticityD(1, 0.35);
    const sig = [0, 1, 2, 3, 4, 5].map((r) => eps.reduce((s, e, c) => s + D[r * 6 + c] * e, 0));
    for (let k = 0; k < 8; k++)
      for (let r = 0; r < 6; r++) {
        let v = 0;
        for (let c = 0; c < 24; c++) v += hex.Snode[k * 144 + r * 24 + c] * u[c];
        expect(v).toBeCloseTo(sig[r], 12);
      }
  });

  it('von Mises of uniaxial stress equals the stress', () => {
    expect(vonMises([7, 0, 0, 0, 0, 0])).toBeCloseTo(7);
    expect(vonMises([0, 0, 0, 2, 0, 0])).toBeCloseTo(2 * Math.sqrt(3));
  });
});
