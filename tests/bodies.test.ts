/** Multi-body files, mesh refinement, contact detection, point and circular loads. */
import { describe, expect, it } from 'vitest';
import { runAnalysis } from '../src/core/analysis';
import { contactTriangles } from '../src/core/contact';
import { distributeLoad } from '../src/core/loads';
import { DEFAULT_MATERIALS, G_N_PER_KG } from '../src/core/materials';
import {
  boxMesh, checkMesh, fromSoup, subMesh, meshBBox, meshVolume, mergeMeshes, refineMesh, triangleComponents, triangleNormal,
} from '../src/core/mesh';
import { countSolid, voxelize } from '../src/core/voxelize';
import { reactionsFor } from '../src/core/whatif';
import { DEFAULT_LIMITS } from '../src/core/evaluate';
import { facesWithNormal } from './helpers';

const mat = DEFAULT_MATERIALS[0];

describe('multiple bodies', () => {
  it('overlapping bodies are united by the voxelizer (no parity holes)', () => {
    const a = boxMesh([0, 0, 0], [20, 10, 10]);
    const b = boxMesh([10, 0, 0], [30, 10, 10]); // overlaps a by 10 mm
    const g = voxelize(mergeMeshes([a, b]), 1);
    expect(countSolid(g)).toBe(30 * 10 * 10);
  });

  it('shell labels separate the bodies', () => {
    const m = mergeMeshes([boxMesh([0, 0, 0], [1, 1, 1]), boxMesh([5, 0, 0], [6, 1, 1]), boxMesh([9, 0, 0], [10, 1, 1])]);
    expect(triangleComponents(m).count).toBe(3);
  });

  it('touching bodies welded into one STL soup stay separate', () => {
    const soup = (m: ReturnType<typeof boxMesh>) => Float32Array.from(Array.from(m.indices).flatMap((i) => [0, 1, 2].map((k) => m.positions[3 * i + k])));
    const a = soup(boxMesh([0, 0, 0], [20, 20, 20])), b = soup(boxMesh([20, 0, 0], [40, 20, 20]));
    const both = new Float32Array(a.length + b.length);
    both.set(a); both.set(b, a.length);
    const m = fromSoup(both);
    expect(m.positions.length / 3).toBeLessThan(16); // the shared face is welded
    const { label, count } = triangleComponents(m);
    expect(count).toBe(2);
    for (let c = 0; c < 2; c++) {
      const tris = Array.from(label.keys()).filter((t) => label[t] === c);
      const sm = subMesh(m, tris);
      expect(checkMesh(sm).boundaryEdges).toBe(0);
      expect(Math.abs(meshVolume(sm))).toBeCloseTo(8000, 3);
      const bb = meshBBox(sm);
      expect(bb.max[0] - bb.min[0]).toBeCloseTo(20, 6);
    }
  });
});

describe('mesh refinement', () => {
  it('splits long edges, stays watertight and keeps the volume', () => {
    const m = boxMesh([0, 0, 0], [100, 10, 4]);
    const r = refineMesh(m, 3);
    expect(checkMesh(r).boundaryEdges).toBe(0);
    expect(meshVolume(r)).toBeCloseTo(meshVolume(m), 6);
    const p = r.positions, ix = r.indices;
    let maxE = 0;
    for (let t = 0; t < ix.length / 3; t++)
      for (let e = 0; e < 3; e++) {
        const a = ix[t * 3 + e] * 3, b = ix[t * 3 + ((e + 1) % 3)] * 3;
        maxE = Math.max(maxE, Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]));
      }
    expect(maxE).toBeLessThanOrEqual(3);
  });

  it('respects the triangle cap', () => {
    const r = refineMesh(boxMesh([0, 0, 0], [100, 100, 100]), 0.1, 5000);
    expect(r.indices.length / 3).toBeLessThanOrEqual(5000);
  });
});

describe('contact detection', () => {
  it('finds the patch of the part touched by a block sitting on it', () => {
    const part = refineMesh(boxMesh([0, 0, 0], [60, 20, 5]), 1.5);
    const block = boxMesh([20, 5, 5], [30, 15, 15]);
    const tris = contactTriangles(part, block, 0.2);
    expect(tris.length).toBeGreaterThan(0);
    const n: [number, number, number] = [0, 0, 0];
    let area = 0;
    for (const t of tris) {
      area += triangleNormal(part, t, n);
      expect(n[2]).toBeGreaterThan(0.99);
      const ix = part.indices, p = part.positions;
      const cx = (p[ix[t * 3] * 3] + p[ix[t * 3 + 1] * 3] + p[ix[t * 3 + 2] * 3]) / 3;
      expect(cx).toBeGreaterThan(20 - 1.5);
      expect(cx).toBeLessThan(30 + 1.5);
    }
    expect(area).toBeGreaterThan(0.6 * 100);
    expect(area).toBeLessThan(1.6 * 100);
  });

  it('no contact with a distant body', () => {
    expect(contactTriangles(boxMesh([0, 0, 0], [10, 10, 10]), boxMesh([20, 0, 0], [30, 10, 10]), 0.5)).toEqual([]);
  });
});

describe('point and circular loads', () => {
  const m = boxMesh([0, 0, 0], [100, 10, 10]);
  const top = facesWithNormal(m, 2, 1);

  it('a circular load acts only within its radius, with the full force', () => {
    const g = voxelize(m, 1);
    const f = distributeLoad(g, m, { triangles: top, kg: 2, center: [50, 5, 10], radius: 3 }, () => true)!;
    let total = 0;
    for (const [gn, v] of f) {
      const i = gn % 101, j = Math.floor(gn / 101) % 11;
      expect(Math.hypot(i - 50, j - 5)).toBeLessThanOrEqual(3 + 1e-9);
      total += v[2];
    }
    expect(total).toBeCloseTo(-2 * G_N_PER_KG, 9);
  });

  it('a point load acts on the nearest node; reactions balance, the peak is not evaluated', () => {
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: false, fixed: facesWithNormal(m, 0, -1),
      loads: [{ triangles: top, kg: 1, center: [100, 5, 10], radius: 0 }],
    });
    const R = reactionsFor(r.data, { material: mat, limits: DEFAULT_LIMITS });
    expect(Math.abs(R[0][2])).toBeCloseTo(G_N_PER_KG, 6);
    // the weak point is at the clamp side, not at the point load
    expect(r.weakPoint![0]).toBeLessThan(50);
    expect(meshBBox(m).max[0]).toBe(100);
  });
});
