export type Rating = 'green' | 'yellow' | 'red';

export interface Limits {
  /** safety factor >= green -> green */
  green: number;
  /** safety factor >= yellow -> yellow, else red */
  yellow: number;
}

export const DEFAULT_LIMITS: Limits = { green: 2, yellow: 1.2 };

export function rate(sf: number, limits: Limits = DEFAULT_LIMITS): Rating {
  if (sf >= limits.green) return 'green';
  if (sf >= limits.yellow) return 'yellow';
  return 'red';
}
