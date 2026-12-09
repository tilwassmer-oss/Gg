import { describe, expect, it } from 'vitest';
import de from '../src/i18n/de.json';
import en from '../src/i18n/en.json';
import { exampleBracket } from '../src/app/examples';
import { checkMesh, fromSoup, meshVolume } from '../src/core/mesh';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

describe('i18n', () => {
  it('German and English have the same keys and no empty texts', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    for (const v of [...Object.values(de), ...Object.values(en)]) expect(v.trim().length).toBeGreaterThan(0);
  });

  it('placeholders match between languages', () => {
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const k of Object.keys(de) as (keyof typeof de)[]) expect(ph(en[k]), k).toBe(ph(de[k]));
  });

  it('every literal t("...") key used in the code exists', () => {
    const used = new Set<string>();
    for (const f of sources('src')) {
      for (const m of readFileSync(f, 'utf8').matchAll(/\bt\('([\w.+-]+)'/g)) used.add(m[1]);
    }
    for (const k of used) expect(de, k).toHaveProperty([k]);
  });

  it('dynamic keys exist (stages, warnings, errors, directions, ratings)', () => {
    const keys = [
      ...['voxelize', 'setup', 'solveLoad', 'solveWeight', 'post'].map((s) => `stage.${s}`),
      ...['floatingRemoved', 'thinWalls', 'notConverged', 'loadOnRemoved'].map((s) => `warn.${s}`),
      ...['noFixed', 'noLoad', 'empty', 'fixedNotOnPart', 'underconstrained'].map((s) => `error.${s}`),
      ...['down', 'up', '+x', '-x', '+y', '-y', 'normal'].map((s) => `dir.${s}`),
      ...['green', 'yellow', 'red'].map((s) => `result.${s}`),
    ];
    for (const k of keys) {
      expect(de, k).toHaveProperty([k]);
      expect(en, k).toHaveProperty([k]);
    }
  });
});

describe('example model', () => {
  it('bracket is closed and has the expected volume', () => {
    const m = fromSoup(exampleBracket());
    expect(checkMesh(m)).toEqual({ boundaryEdges: 0, components: 1 });
    expect(meshVolume(m)).toBeCloseTo((6 * 40 + 54 * 6) * 20, 3);
  });
});
