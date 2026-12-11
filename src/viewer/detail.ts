/**
 * Display detail by device performance: more triangles in the viewport on fast machines. Rough tiers from the
 * number of cores, the memory (where the browser reports it) and whether it is a phone or tablet.
 */
export type DetailTier = 1 | 2 | 3;

export function detailTier(): DetailTier {
  const nav = typeof navigator !== 'undefined' ? navigator as Navigator & { deviceMemory?: number } : null;
  if (!nav) return 1;
  const cores = nav.hardwareConcurrency ?? 2;
  const mem = nav.deviceMemory ?? 8; // only Chromium reports it (capped at 8)
  const mobile = /Android|iPhone|iPad|Mobile/i.test(nav.userAgent) || (nav.maxTouchPoints > 1 && !/Windows/i.test(nav.userAgent) && cores <= 8);
  if (mobile || cores <= 4 || mem <= 4) return 1;
  if (cores >= 8 && mem >= 8) return 3;
  return 2;
}

/** model refinement in the editor: longest edge (fraction of the model size) and triangle cap */
export const MODEL_DETAIL: Record<DetailTier, { div: number; maxTriangles: number }> = {
  1: { div: 60, maxTriangles: 200_000 },
  2: { div: 90, maxTriangles: 400_000 },
  3: { div: 120, maxTriangles: 700_000 },
};

/** result surface: sample spacing in voxel edges and triangle cap */
export const RESULT_DETAIL: Record<DetailTier, { spacing: number; maxTriangles: number }> = {
  1: { spacing: 1.5, maxTriangles: 300_000 },
  2: { spacing: 1.1, maxTriangles: 600_000 },
  3: { spacing: 0.8, maxTriangles: 1_000_000 },
};
