/** Sliding supports and pins (bolt in a hole), rigid-body check. */
import { describe, expect, it } from 'vitest';
import { AnalysisError, runAnalysis } from '../src/core/analysis';
import { DEFAULT_MATERIALS, G_N_PER_KG } from '../src/core/materials';
import { floodSelectSmooth, selectTriangles, triangleAdjacency } from '../src/core/mesh';
import { fitPinAxis, rigidRank } from '../src/core/supports';
import { beam, beamTwoHoles, facesWithNormal, holeTriangles, meanOver, relErr } from './helpers';

const mat = DEFAULT_MATERIALS[0];
const E = mat.E, G = E / (2 * (1 + mat.nu));

describe('rigid body check', () => {
  it('rank of typical constraint sets', () => {
    const pts: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]];
    const z: [number, number, number] = [0, 0, 1];
    expect(rigidRank(pts, pts.map(() => [z]))).toBe(3); // plane resting on a table: tz, rx, ry
    expect(rigidRank(pts, pts.map(() => [[1, 0, 0], [0, 1, 0], z]))).toBe(6); // clamped face
    expect(rigidRank([[0, 0, 0]], [[[1, 0, 0], [0, 1, 0], z]])).toBe(3); // single point: rotations free
  });

  it('fits the axis of a hole', () => {
    const m = beamTwoHoles();
    const { axis, center } = fitPinAxis(m, holeTriangles(m, 5, 5, 2));
    expect(Math.abs(axis[1])).toBeCloseTo(1, 6);
    expect(center[0]).toBeCloseTo(5, 3);
    expect(center[2]).toBeCloseTo(5, 3);
  });

  it('only a pin: part can still rotate -> underconstrained', () => {
    const m = beamTwoHoles();
    expect(() => runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: true, loads: [],
      supports: [{ type: 'pin', triangles: holeTriangles(m, 5, 5, 2) }],
    })).toThrowError(new AnalysisError('underconstrained'));
  });

  it('only a sliding support on the bottom -> underconstrained', () => {
    const m = beam(100, 10, 10);
    expect(() => runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: true, loads: [],
      supports: [{ type: 'slide', triangles: facesWithNormal(m, 2, -1) }],
    })).toThrowError(/underconstrained/);
  });
});

describe('sliding supports', () => {
  it('bar on three sliding faces is in exact uniaxial tension (no clamp effects)', () => {
    const m = beam(100, 10, 10);
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'fast', selfWeight: false,
      supports: [
        { type: 'slide', triangles: facesWithNormal(m, 0, -1) },
        { type: 'slide', triangles: facesWithNormal(m, 1, -1) },
        { type: 'slide', triangles: facesWithNormal(m, 2, -1) },
      ],
      loads: [{ triangles: facesWithNormal(m, 0, 1), kg: 100, dir: [1, 0, 0] }],
    });
    const F = 100 * G_N_PER_KG, A = 100;
    const elong = meanOver(r.fe, r.fe.u, 3, 0, (x) => Math.abs(x - 100) < 1e-6);
    expect(relErr(r.maxStress, F / A)).toBeLessThan(0.01);
    expect(relErr(elong, (F * 100) / (E * A))).toBeLessThan(0.01);
  });
});

describe('pins (accurate mode, hand calculation < 5 %)', () => {
  it('simply supported beam on two pins, central load: deflection and bending stress', () => {
    const m = beamTwoHoles();
    const r = runAnalysis({
      mesh: m, material: mat, mode: 'accurate', selfWeight: false,
      supports: [
        { type: 'pin', triangles: holeTriangles(m, 5, 5, 2) },
        { type: 'pin', triangles: holeTriangles(m, 115, 5, 2) },
      ],
      loads: [{ triangles: selectTriangles(m, (x, _y, _z, n) => n[2] > 0.99 && Math.abs(x - 60) < 3), kg: 2 }],
    });
    const F = 2 * G_N_PER_KG, I = (10 * 10 ** 3) / 12, S = 110, h = r.voxelSize;
    const dRef = (F * S ** 3) / (48 * E * I) + (F * S) / (4 * (5 / 6) * G * 100);
    const d = -meanOver(r.fe, r.fe.u, 3, 2, (x, _y, z) => Math.abs(x - 60) < h / 2 && Math.abs(z - 5) < h / 2);
    let xg = 0;
    const { coords } = r.fe;
    for (let n = 0; n < coords.length / 3; n++) if (Math.abs(coords[n * 3] - 32.5) < 0.51 * h) { xg = coords[n * 3]; break; }
    const sb = meanOver(r.fe, r.fe.stress, 6, 0, (x, _y, z) => Math.abs(x - xg) < 1e-6 && Math.abs(z) < 1e-6);
    const sRef = ((F / 2) * (xg - 5) * 5) / I;
    console.log(`two pins: voxels=${r.voxels} it=${r.iterations} t=${r.seconds.toFixed(1)}s defl ${d.toFixed(4)} ref ${dRef.toFixed(4)} | sigma ${sb.toFixed(3)} ref ${sRef.toFixed(3)}`);
    expect(relErr(d, dRef)).toBeLessThan(0.05);
    expect(relErr(sb, sRef)).toBeLessThan(0.05);
  });
});

describe('smooth flood fill', () => {
  it('selects the whole wall of a hole from one triangle, but not the flat faces', () => {
    const m = beamTwoHoles();
    const wall = holeTriangles(m, 5, 5, 2);
    const sel = floodSelectSmooth(m, triangleAdjacency(m), wall[0], 20);
    expect(new Set(sel)).toEqual(new Set(wall));
  });
});
