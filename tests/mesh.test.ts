import { describe, expect, it } from 'vitest';
import { boxMesh, checkMesh, floodSelect, fromSoup, meshVolume, scaleHint, meshBBox, triangleAdjacency } from '../src/core/mesh';
import { parseSTL, writeBinarySTL } from '../src/core/stl';
import { countSolid, voxelize } from '../src/core/voxelize';
import { surfaceNodeWeights } from '../src/core/bc';
import { facesWithNormal } from './helpers';

function soupOf(m: ReturnType<typeof boxMesh>): Float32Array {
  const s = new Float32Array(m.indices.length * 3);
  for (let i = 0; i < m.indices.length; i++)
    for (let d = 0; d < 3; d++) s[i * 3 + d] = m.positions[m.indices[i] * 3 + d];
  return s;
}

/** Closed triangulated sphere (UV) */
function sphereSoup(r: number, nu = 48, nv = 24): number[] {
  const P = (i: number, j: number) => {
    const th = (Math.PI * j) / nv, ph = (2 * Math.PI * i) / nu;
    return [r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th)];
  };
  const out: number[] = [];
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
      if (j > 0) out.push(...a, ...d, ...b);
      if (j < nv - 1) out.push(...b, ...d, ...c);
    }
  return out;
}

describe('mesh', () => {
  it('box volume and STL round trip', () => {
    const m = boxMesh([0, 0, 0], [10, 20, 30]);
    expect(meshVolume(m)).toBeCloseTo(6000);
    const m2 = fromSoup(parseSTL(writeBinarySTL(soupOf(m))));
    expect(meshVolume(m2)).toBeCloseTo(6000, 3);
    expect(checkMesh(m2)).toEqual({ boundaryEdges: 0, components: 1 });
  });

  it('ASCII STL', () => {
    const txt = `solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n`;
    expect(Array.from(parseSTL(new TextEncoder().encode(txt).buffer as ArrayBuffer))).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  it('inverted mesh is reoriented', () => {
    const m = boxMesh([0, 0, 0], [1, 1, 1]);
    const s = soupOf(m);
    for (let t = 0; t < s.length; t += 9) for (let k = 0; k < 3; k++) [s[t + 3 + k], s[t + 6 + k]] = [s[t + 6 + k], s[t + 3 + k]];
    expect(meshVolume(fromSoup(s))).toBeCloseTo(1);
  });

  it('scale hint', () => {
    expect(scaleHint(meshBBox(boxMesh([0, 0, 0], [1, 1, 1])))).toBe('tooSmall');
    expect(scaleHint(meshBBox(boxMesh([0, 0, 0], [50, 1, 1])))).toBe(null);
    expect(scaleHint(meshBBox(boxMesh([0, 0, 0], [5000, 1, 1])))).toBe('tooLarge');
  });

  it('flood select picks a whole planar face only', () => {
    const m = boxMesh([0, 0, 0], [10, 2, 2]);
    const adj = triangleAdjacency(m);
    const top = facesWithNormal(m, 2, 1);
    const sel = floodSelect(m, adj, top[0], 10);
    expect(sel.sort()).toEqual(top.sort());
  });
});

describe('voxelize', () => {
  it('box aligned to voxel size is exact', () => {
    const g = voxelize(boxMesh([0, 0, 0], [10, 4, 2]), 0.5);
    expect([g.nx, g.ny, g.nz]).toEqual([20, 8, 4]);
    expect(countSolid(g)).toBe(640);
  });

  it('sphere voxel volume close to mesh volume', () => {
    const m = fromSoup(sphereSoup(10));
    const g = voxelize(m, 0.5);
    const vv = countSolid(g) * 0.125;
    expect(Math.abs(vv - meshVolume(m)) / meshVolume(m)).toBeLessThan(0.02);
  });

  it('surface weights of a face sum to its area', () => {
    const m = boxMesh([0, 0, 0], [10, 4, 2]);
    const g = voxelize(m, 0.5);
    const w = surfaceNodeWeights(g, m, facesWithNormal(m, 0, 1));
    let s = 0;
    for (const v of w.values()) s += v;
    expect(s).toBeCloseTo(8);
    expect(w.size).toBe(9 * 5); // nodes of the 8x4 face grid... (4/0.5+1)*(2/0.5+1)
  });
});
