/** Geometry helpers for the 3D symbols of supports and loads. */
import { cylinderFit, triangleNormal, trianglesArea, type TriMesh, type Vec3 } from '../core/mesh';
import type { SupportType } from '../core/supports';
import type { SupportGlyph } from '../viewer/viewer';

export const SUPPORT_COLORS: Record<SupportType, string> = { fixed: '#2f6fdb', slide: '#0ca678', pin: '#7950f2' };

/** Area centroid, mean normal and flatness (|Σ A n| / Σ A, 1 = flat) of a triangle region. */
export function regionCentroidNormal(m: TriMesh, tris: number[]): { c: Vec3; n: Vec3; flatness: number } {
  const c: Vec3 = [0, 0, 0], n: Vec3 = [0, 0, 0], tn: Vec3 = [0, 0, 0];
  let A = 0;
  for (const t of tris) {
    const a = triangleNormal(m, t, tn);
    for (let k = 0; k < 3; k++) {
      const v = m.indices[t * 3 + k];
      for (let d = 0; d < 3; d++) c[d] += (a / 3) * m.positions[v * 3 + d];
    }
    for (let d = 0; d < 3; d++) n[d] += a * tn[d];
    A += a;
  }
  for (let d = 0; d < 3; d++) c[d] /= A || 1;
  const l = Math.hypot(...n) || 1;
  return { c, n: [n[0] / l, n[1] / l, n[2] / l], flatness: A > 0 ? Math.hypot(...n) / A : 0 };
}

/** 3D symbol of a support, sized after the supported face (pin: along the fitted hole axis). */
export function supportGlyph(m: TriMesh, sp: { type: SupportType; triangles: number[] }, size: number): SupportGlyph {
  const color = SUPPORT_COLORS[sp.type];
  if (sp.type === 'pin') {
    const fit = cylinderFit(m, sp.triangles);
    if (fit) {
      // axis through the hole, as long as the wall along the axis
      let lo = Infinity, hi = -Infinity;
      for (const t of sp.triangles)
        for (let k = 0; k < 3; k++) {
          const v = m.indices[t * 3 + k] * 3;
          const s = (m.positions[v] - fit.center[0]) * fit.axis[0] + (m.positions[v + 1] - fit.center[1]) * fit.axis[1] + (m.positions[v + 2] - fit.center[2]) * fit.axis[2];
          lo = Math.min(lo, s); hi = Math.max(hi, s);
        }
      const mid = (lo + hi) / 2;
      const origin = fit.center.map((c, d) => c + mid * fit.axis[d]) as Vec3;
      return { type: 'pin', color, origin, dir: fit.axis, extent: Math.max((hi - lo) / 2, size * 0.02) };
    }
  }
  const { c, n } = regionCentroidNormal(m, sp.triangles);
  const extent = Math.min(size * 0.12, Math.max(size * 0.04, Math.sqrt(trianglesArea(m, sp.triangles)) / 2));
  return { type: sp.type === 'pin' ? 'fixed' : sp.type, color, origin: c, dir: n, extent };
}

