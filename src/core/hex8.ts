/**
 * 8-node hexahedron with Wilson/Taylor incompatible modes (statically condensed), for a
 * cube element of edge length 1 and E = 1. For edge h and modulus E:
 *   K = E*h*K1,  stress = (E/h) * S * u_e.
 *
 * Local node order (natural coords):
 *   0(-,-,-) 1(+,-,-) 2(+,+,-) 3(-,+,-) 4(-,-,+) 5(+,-,+) 6(+,+,+) 7(-,+,+)
 * Strain/stress order: xx, yy, zz, xy, yz, zx (engineering shear strains).
 */
export const NODE_SIGNS: readonly (readonly [number, number, number])[] = [
  [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
  [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
];

export interface Hex8 {
  /** 24x24 stiffness, row-major, for h = 1, E = 1 */
  K: Float64Array;
  /** Stress at each of the 8 corners: 8 matrices of 6x24 (row-major), h = 1, E = 1 (Gauss-point extrapolation) */
  Snode: Float64Array;
  /** Stress at the element centre, 6x24 */
  Scenter: Float64Array;
  nu: number;
  /** incompatible modes from the nodal displacements, α = R·u_e (9x24, dimensionless) */
  R: Float64Array;
  /** inverse of the incompatible-mode stiffness Kαα for h = 1, E = 1 (9x9) */
  KaaInv: Float64Array;
}

export function elasticityD(E: number, nu: number): Float64Array {
  const lam = (E * nu) / ((1 + nu) * (1 - 2 * nu));
  const mu = E / (2 * (1 + nu));
  const D = new Float64Array(36);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) D[i * 6 + j] = lam;
    D[i * 6 + i] = lam + 2 * mu;
    D[(i + 3) * 6 + (i + 3)] = mu;
  }
  return D;
}

/** Fill strain-displacement rows for a field with gradient (gx,gy,gz) into column block col of B (6 x ncol). */
function putB(B: Float64Array, ncol: number, col: number, gx: number, gy: number, gz: number) {
  // u_x
  B[0 * ncol + col] = gx; B[3 * ncol + col] = gy; B[5 * ncol + col] = gz;
  // u_y
  B[1 * ncol + col + 1] = gy; B[3 * ncol + col + 1] = gx; B[4 * ncol + col + 1] = gz;
  // u_z
  B[2 * ncol + col + 2] = gz; B[4 * ncol + col + 2] = gy; B[5 * ncol + col + 2] = gx;
}

/** B matrices at natural point for unit cube: compatible (6x24) and incompatible (6x9). */
function bMatrices(xi: number, eta: number, zeta: number) {
  const Bu = new Float64Array(6 * 24);
  const Ba = new Float64Array(6 * 9);
  const s = 2; // d(xi)/dx for edge length 1
  for (let a = 0; a < 8; a++) {
    const [p, q, r] = NODE_SIGNS[a];
    const gx = (p * (1 + q * eta) * (1 + r * zeta)) / 8 * s;
    const gy = ((1 + p * xi) * q * (1 + r * zeta)) / 8 * s;
    const gz = ((1 + p * xi) * (1 + q * eta) * r) / 8 * s;
    putB(Bu, 24, a * 3, gx, gy, gz);
  }
  putB(Ba, 9, 0, -2 * xi * s, 0, 0);
  putB(Ba, 9, 3, 0, -2 * eta * s, 0);
  putB(Ba, 9, 6, 0, 0, -2 * zeta * s);
  return { Bu, Ba };
}

/** C (m x n) += alpha * A^T (k x m)^T * B (k x n) */
function addAtB(C: Float64Array, A: Float64Array, B: Float64Array, k: number, m: number, n: number, alpha: number) {
  for (let i = 0; i < m; i++)
    for (let j = 0; j < n; j++) {
      let s = 0;
      for (let l = 0; l < k; l++) s += A[l * m + i] * B[l * n + j];
      C[i * n + j] += alpha * s;
    }
}

function matMul(A: Float64Array, B: Float64Array, m: number, k: number, n: number): Float64Array {
  const C = new Float64Array(m * n);
  for (let i = 0; i < m; i++)
    for (let l = 0; l < k; l++) {
      const a = A[i * k + l];
      if (a === 0) continue;
      for (let j = 0; j < n; j++) C[i * n + j] += a * B[l * n + j];
    }
  return C;
}

/** Solve A X = B (A n x n, B n x m), Gaussian elimination with partial pivoting. Returns X. */
export function solveDense(Ain: Float64Array, Bin: Float64Array, n: number, m: number): Float64Array {
  const A = Float64Array.from(Ain), B = Float64Array.from(Bin);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[piv * n + c])) piv = r;
    if (piv !== c) {
      for (let j = 0; j < n; j++) [A[c * n + j], A[piv * n + j]] = [A[piv * n + j], A[c * n + j]];
      for (let j = 0; j < m; j++) [B[c * m + j], B[piv * m + j]] = [B[piv * m + j], B[c * m + j]];
    }
    const d = A[c * n + c];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r * n + c] / d;
      if (f === 0) continue;
      for (let j = c; j < n; j++) A[r * n + j] -= f * A[c * n + j];
      for (let j = 0; j < m; j++) B[r * m + j] -= f * B[c * m + j];
    }
  }
  for (let r = 0; r < n; r++) {
    const d = A[r * n + r];
    for (let j = 0; j < m; j++) B[r * m + j] /= d;
  }
  return B;
}

export function buildHex8(nu: number): Hex8 {
  const D = elasticityD(1, nu);
  const g = 1 / Math.sqrt(3);
  const w = 1 / 8; // detJ for unit cube (gauss weights = 1)
  const Kuu = new Float64Array(24 * 24);
  const Kua = new Float64Array(24 * 9);
  const Kaa = new Float64Array(9 * 9);
  const gps: { Bu: Float64Array; Ba: Float64Array; signs: [number, number, number] }[] = [];
  for (const [p, q, r] of NODE_SIGNS) {
    const { Bu, Ba } = bMatrices(p * g, q * g, r * g);
    gps.push({ Bu, Ba, signs: [p, q, r] });
    const DBu = matMul(D, Bu, 6, 6, 24);
    const DBa = matMul(D, Ba, 6, 6, 9);
    addAtB(Kuu, Bu, DBu, 6, 24, 24, w);
    addAtB(Kua, Bu, DBa, 6, 24, 9, w);
    addAtB(Kaa, Ba, DBa, 6, 9, 9, w);
  }
  // R = -Kaa^-1 * Kau  (9 x 24), Kau = Kua^T
  const Kau = new Float64Array(9 * 24);
  for (let i = 0; i < 24; i++) for (let j = 0; j < 9; j++) Kau[j * 24 + i] = Kua[i * 9 + j];
  const R = solveDense(Kaa, Kau, 9, 24);
  for (let i = 0; i < R.length; i++) R[i] = -R[i];
  const K = Float64Array.from(Kuu);
  const KuaR = matMul(Kua, R, 24, 9, 24);
  for (let i = 0; i < K.length; i++) K[i] += KuaR[i];
  // symmetrize round-off
  for (let i = 0; i < 24; i++)
    for (let j = i + 1; j < 24; j++) {
      const v = (K[i * 24 + j] + K[j * 24 + i]) / 2;
      K[i * 24 + j] = v;
      K[j * 24 + i] = v;
    }

  // Stress matrices at Gauss points: S_g = D (Bu + Ba R)
  const Sg = gps.map(({ Bu, Ba }) => {
    const Beff = Float64Array.from(Bu);
    const BaR = matMul(Ba, R, 6, 9, 24);
    for (let i = 0; i < Beff.length; i++) Beff[i] += BaR[i];
    return matMul(D, Beff, 6, 6, 24);
  });
  // Extrapolate to corners: trilinear in Gauss-point coordinates, corner at sqrt(3)*sign
  const s3 = Math.sqrt(3);
  const Snode = new Float64Array(8 * 6 * 24);
  for (let k = 0; k < 8; k++) {
    const [a, b, c] = NODE_SIGNS[k];
    for (let gi = 0; gi < 8; gi++) {
      const [p, q, r] = gps[gi].signs;
      const N = ((1 + p * a * s3) * (1 + q * b * s3) * (1 + r * c * s3)) / 8;
      const S = Sg[gi];
      for (let i = 0; i < 144; i++) Snode[k * 144 + i] += N * S[i];
    }
  }
  const Scenter = new Float64Array(144);
  for (let gi = 0; gi < 8; gi++) for (let i = 0; i < 144; i++) Scenter[i] += Sg[gi][i] / 8;
  const I9 = new Float64Array(81);
  for (let i = 0; i < 9; i++) I9[i * 9 + i] = 1;
  return { K, Snode, Scenter, nu, R, KaaInv: solveDense(Kaa, I9, 9, 9) };
}

/** von Mises equivalent stress from [xx,yy,zz,xy,yz,zx] at offset o. */
export function vonMises(s: ArrayLike<number>, o = 0): number {
  const a = s[o], b = s[o + 1], c = s[o + 2], xy = s[o + 3], yz = s[o + 4], zx = s[o + 5];
  return Math.sqrt(0.5 * ((a - b) ** 2 + (b - c) ** 2 + (c - a) ** 2) + 3 * (xy * xy + yz * yz + zx * zx));
}
