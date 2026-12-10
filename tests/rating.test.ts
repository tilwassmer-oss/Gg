/** Traffic-light colours carry a symbol as well (review D5.3: not colour alone). */
import { expect, it } from 'vitest';
import { RATING_ICON } from '../src/app/ResultScreen';
import { ICON_NAMES } from '../src/app/icons';

it('every rating has its own symbol: ✓ green, ! yellow, ✕ red', () => {
  expect(RATING_ICON).toEqual({ green: 'check', yellow: 'warn', red: 'close' });
  for (const n of Object.values(RATING_ICON)) expect(ICON_NAMES).toContain(n);
});
