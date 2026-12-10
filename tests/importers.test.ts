import { describe, expect, it } from 'vitest';
import { importFile, yUpToZUp } from '../src/app/importers';

// A thin tall wedge in Y-up convention: height 10 along +Y, footprint in x/z.
const OBJ = `v 0 0 0
v 2 0 0
v 0 10 0
v 0 0 3
f 1 2 3
f 1 3 4
f 1 4 2
f 2 4 3
`;

function bounds(soup: Float32Array) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < soup.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], soup[i]);
    hi[i % 3] = Math.max(hi[i % 3], soup[i]);
  }
  return { lo, hi };
}

describe('Y-up import (OBJ)', () => {
  it('maps (x, y, z) → (x, −z, y), a proper rotation', () => {
    const s = yUpToZUp(new Float32Array([1, 2, 3]));
    expect(Array.from(s)).toEqual([1, -3, 2]);
  });

  it('OBJ with yUp stands on Z; without it Y stays the long axis', async () => {
    const file = new File([OBJ], 'wedge.obj');
    const plain = bounds((await importFile(file)).parts[0].soup);
    expect(plain.hi[1] - plain.lo[1]).toBeCloseTo(10);
    expect(plain.hi[2] - plain.lo[2]).toBeCloseTo(3);
    const up = bounds((await importFile(file, { yUp: true })).parts[0].soup);
    expect(up.hi[2] - up.lo[2]).toBeCloseTo(10);
    expect(up.lo[2]).toBeCloseTo(0);
    expect(up.hi[1] - up.lo[1]).toBeCloseTo(3);
    expect(up.hi[0] - up.lo[0]).toBeCloseTo(2);
  });
});
