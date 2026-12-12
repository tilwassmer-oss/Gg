/**
 * Mouse pointer for each tool: a small crosshair (the hot spot) with the tool's symbol beside it, in the tool's
 * colour, so the pointer always says what a click will do. CSS cursor values (SVG data URLs with a fallback).
 */
const svg = (body: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'>${body}</svg>`)}") 8 8, crosshair`;

/** crosshair at (8, 8) with a white halo, readable on light and dark models */
const cross = (c: string) =>
  `<g stroke='white' stroke-width='4' stroke-linecap='round'><path d='M8 1v4M8 11v4M1 8h4M11 8h4'/></g>`
  + `<g stroke='${c}' stroke-width='2' stroke-linecap='round'><path d='M8 1v4M8 11v4M1 8h4M11 8h4'/></g><circle cx='8' cy='8' r='1.6' fill='${c}' stroke='white'/>`;

/** badge with a symbol at the lower right */
const badge = (c: string, inner: string) =>
  `<circle cx='22' cy='22' r='9' fill='${c}' stroke='white' stroke-width='2'/><g fill='none' stroke='white' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'>${inner}</g>`;

const SYMBOLS = {
  // clamp: a plate with hatching
  fixed: `<path d='M17 19h10M18 19l-2 4M21 19l-2 4M24 19l-2 4M27 19l-2 4'/>`,
  // sliding: plate on two rollers
  slide: `<path d='M17 18h10'/><circle cx='19.5' cy='22.5' r='1.8'/><circle cx='24.5' cy='22.5' r='1.8'/>`,
  // pin: ring with an axis
  pin: `<circle cx='22' cy='22' r='3.6'/><path d='M22 15.5v3M22 25.5v3'/>`,
  // face load: arrow onto a plate
  face: `<path d='M22 15v8M19 20l3 3 3-3M17 27h10'/>`,
  // point load: arrow onto a dot
  point: `<path d='M22 15v7M19 19l3 3 3-3'/><circle cx='22' cy='26' r='1.2' fill='white'/>`,
  // circle load: arrow onto a ring
  circle: `<path d='M22 14v6M19.5 17.5l2.5 2.5 2.5-2.5'/><ellipse cx='22' cy='26' rx='5' ry='2'/>`,
  // print bed: plate with a part on it
  bed: `<path d='M16 26h12M19 26v-5h6v5'/>`,
  // keep: plus
  keep: `<path d='M22 17v10M17 22h10'/>`,
} as const;

export type CursorTool = keyof typeof SYMBOLS;

const cache = new Map<string, string>();
export function toolCursor(tool: CursorTool, color: string): string {
  const k = tool + color;
  let c = cache.get(k);
  if (!c) cache.set(k, (c = svg(cross(color) + badge(color, SYMBOLS[tool]))));
  return c;
}
