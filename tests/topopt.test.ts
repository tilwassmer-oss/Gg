import { describe, expect, it } from 'vitest';
import { runAnalysis, runTopology } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { binaryStl, voxelSurface } from '../src/core/topopt';
import { beam, facesWithNormal } from './helpers';

const PLA = DEFAULT_MATERIALS[0];

describe('generative design (SIMP)', () => {
  const m = beam(40, 4, 12);
  const inp = {
    mesh: m, material: PLA, voxelSize: 1, selfWeight: false,
    fixed: facesWithNormal(m, 0, -1), loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 5 }],
  };
  const r = runTopology(inp, { volume: 0.4, maxIter: 40 }, () => {});

  it('meets the volume target and gets stiffer per material', () => {
    expect(Math.abs(r.volume - 0.4)).toBeLessThan(0.01);
    // less material is never stiffer than the full part …
    expect(r.compliance).toBeGreaterThan(r.compliance0);
    // … but the optimiser improves strongly on its uniform grey start and ends well
    // above the stiffness a uniformly thinned part would have (0.4³ ≈ 0.06 for SIMP p = 3)
    expect(r.history[r.history.length - 1].c).toBeLessThan(r.history[0].c * 0.5);
    expect(r.compliance0 / r.compliance).toBeGreaterThan(0.2);
  });

  it('keeps the elements at supports and loads solid', () => {
    const { nx } = r.grid;
    let atWall = 0, solid = 0;
    for (let e = 0; e < r.elCell.length; e++) {
      const i = r.elCell[e] % nx;
      if (i === 0 || i === nx - 1) { atWall++; if (r.rho[e] > 0.99) solid++; }
    }
    expect(solid).toBe(atWall);
  });

  it('leaves the analysis hierarchy untouched', () => {
    const a = runAnalysis(inp, () => {});
    const b = runAnalysis(inp, () => {});
    expect(a.maxDisplacement).toBeCloseTo(b.maxDisplacement, 9);
  });

  it('extracts a closed surface and writes a valid binary STL', () => {
    const { positions, indices } = r.surface;
    expect(indices.length).toBeGreaterThan(0);
    const edges = new Map<string, number>();
    for (let t = 0; t < indices.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const a = indices[t + k], b = indices[t + (k + 1) % 3];
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
    }
    for (const n of edges.values()) expect(n % 2).toBe(0);
    // enclosed volume (divergence theorem) is positive and close to the solid voxels
    let vol = 0;
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]].map((i) => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]]);
      vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
    expect(vol).toBeGreaterThan(0.85 * r.volumeSolid * r.solidVolume);
    expect(vol).toBeLessThan(1.1 * r.volumeSolid * r.solidVolume);
    const stl = binaryStl(r.surface);
    const dv = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    expect(dv.getUint32(80, true)).toBe(indices.length / 3);
    expect(stl.byteLength).toBe(84 + 50 * (indices.length / 3));
  });

  it('voxelSurface of one cube is a closed box', () => {
    const s = voxelSurface({ nx: 1, ny: 1, nz: 1, h: 2, origin: [0, 0, 0] }, new Int32Array([0]), [1], 0.5, 0);
    expect(s.indices.length / 3).toBe(12);
    expect(s.positions.length / 3).toBe(8);
  });
});
