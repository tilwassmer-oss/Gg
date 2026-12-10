/** Geometry fidelity: surface the voxel model does not represent (review D2.2). */
import { describe, expect, it } from 'vitest';
import { runAnalysis, UNMAPPED_WARN } from '../src/core/analysis';
import { DEFAULT_MATERIALS } from '../src/core/materials';
import { boxMesh, mergeMeshes, trianglesArea } from '../src/core/mesh';
import { facesWithNormal } from './helpers';

const run = (m: ReturnType<typeof boxMesh>) => runAnalysis({
  mesh: m, material: DEFAULT_MATERIALS[0], voxelSize: 1, selfWeight: false,
  // clamp only the block's end face at x = 0 (not the fin's end face)
  fixed: facesWithNormal(m, 0, -1).filter((t) => m.positions[m.indices[t * 3] * 3] < 1e-6),
  loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 1 }],
});

describe('unmapped surface', () => {
  it('a plain block is fully represented: no warning', () => {
    const r = run(boxMesh([0, 0, 0], [40, 10, 10]));
    expect(r.unmapped!.share).toBe(0);
    expect(r.warnings).not.toContain('unmapped');
  });

  it('a 0.2 mm fin on a block with 1 mm voxels is reported with its area share', () => {
    const block = boxMesh([0, 0, 0], [40, 10, 10]);
    const fin = boxMesh([5, 4.9, 9.5], [35, 5.1, 15]);
    const m = mergeMeshes([block, fin]);
    const r = run(m);
    expect(r.warnings).toContain('unmapped');
    // the fin's side faces (2 × 30 × 5.5 mm) are missing; its share of the surface
    const finTris = Array.from({ length: fin.indices.length / 3 }, (_, i) => block.indices.length / 3 + i);
    const total = trianglesArea(m, Array.from({ length: m.indices.length / 3 }, (_, i) => i));
    const sides = (2 * 30 * 5.5) / total;
    expect(r.unmapped!.share).toBeGreaterThan(sides * 0.9);
    expect(r.unmapped!.share).toBeGreaterThan(UNMAPPED_WARN);
    // only fin triangles are reported
    const set = new Set(finTris);
    expect(Array.from(r.unmapped!.triangles).every((t) => set.has(t))).toBe(true);
  });
});
