/**
 * What of the 3D-print settings reaches the analysis. Pure functions (unit-tested): the print direction only drives the
 * layer check, which is evaluated afterwards; walls & infill change the stiffness and need a new calculation.
 */
import type { PrintStructure } from '../core/fill';
import { isFdm, printable, type Material } from '../core/materials';
import type { Vec3 } from '../core/mesh';

export type PrintPreset = 'solid' | 'light' | 'standard' | 'strong';
/** typical slicer settings: wall = perimeters × 0.4 mm line width */
export const PRINT_PRESETS: Record<PrintPreset, PrintStructure> = {
  solid: { wall: 1, infill: 1 },
  light: { wall: 0.8, infill: 0.1 },
  standard: { wall: 1.2, infill: 0.2 },
  strong: { wall: 1.6, infill: 0.4 },
};
/** start value of the fill settings (also when a project file has none) */
export const DEFAULT_FILL: PrintStructure = PRINT_PRESETS.standard;

export function presetOf(f: PrintStructure): PrintPreset | 'custom' {
  if (f.infill >= 1) return 'solid';
  for (const k of Object.keys(PRINT_PRESETS) as PrintPreset[])
    if (Math.abs(PRINT_PRESETS[k].wall - f.wall) < 1e-6 && Math.abs(PRINT_PRESETS[k].infill - f.infill) < 1e-6) return k;
  return 'custom';
}

export interface PrintState {
  material: Pick<Material, 'category' | 'process'>;
  printed: boolean;
  /** "walls & infill" (experimental) switched on */
  fillEnabled: boolean;
  fill: PrintStructure;
}

/**
 * The print structure handed to the analysis: only for FDM plastics with walls & infill switched on deliberately.
 * For other materials the settings are kept but not applied (switching back restores them).
 */
export function analysisPrint(s: PrintState): PrintStructure | null {
  return printable(s.material) && s.printed && s.fillEnabled && isFdm(s.material) && s.fill.infill < 1 ? s.fill : null;
}

/** Print direction for the layer check (unit vector), null if not printed or not a plastic. */
export function layerDirection(material: Pick<Material, 'category'>, printed: boolean, printVec: Vec3): Vec3 | null {
  if (!printable(material) || !printed) return null;
  const l = Math.hypot(printVec[0], printVec[1], printVec[2]) || 1;
  return [printVec[0] / l, printVec[1] / l, printVec[2] / l];
}

/** Same print structure (null = solid): a stored result computed with `a` is valid for `b`. */
export function samePrint(a: PrintStructure | null | undefined, b: PrintStructure | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.wall === b.wall && a.infill === b.infill;
}

/** Fill settings switched on in files without `fillEnabled`: they were used whenever the part was printed and not solid. */
export function legacyFillEnabled(st: { printed?: boolean; printVec?: unknown; printDir?: unknown; fill?: PrintStructure }): boolean {
  const printed = (st.printVec != null || typeof st.printDir === 'number') && st.printed !== false;
  return printed && !!st.fill && st.fill.infill < 1;
}
