/**
 * Density pipeline of the generative design: a chain of exchangeable stages from the design variables x to the
 * physical densities ρ̄ (generative design v2, see docs/generative-design.md):
 *
 *   x → F (filter) → x̃ → H (projection) → x̂ → [manufacturing filter, later] → Fix (tags) → ρ̄
 *
 * Every stage maps one value per element to one value per element and knows its chain rule: `backward` turns the
 * derivative with respect to its output into the derivative with respect to its input, at the point of the last
 * `forward`. A new stage (e.g. an overhang filter) is inserted into the list without touching the others.
 */

export interface Stage {
  readonly name: string;
  /** out = S(inp); keeps what `backward` needs */
  forward(inp: Float64Array, out: Float64Array): void;
  /** dIn = (∂S/∂inp)ᵀ · dOut at the point of the last forward */
  backward(dOut: Float64Array, dIn: Float64Array): void;
}

/** Element tags: 0 outside the domain (no element), 1 design, 2 keep (solid), 3 keep free (void). */
export const TAG_OUTSIDE = 0, TAG_DESIGN = 1, TAG_KEEP = 2, TAG_VOID = 3;

/** The stages in order, with the intermediate fields of the last forward. */
export class Chain {
  private readonly fields: Float64Array[];
  private readonly g1: Float64Array;
  private readonly g2: Float64Array;

  constructor(readonly stages: Stage[], readonly n: number) {
    this.fields = [new Float64Array(n), ...stages.map(() => new Float64Array(n))];
    this.g1 = new Float64Array(n);
    this.g2 = new Float64Array(n);
  }

  /** ρ̄ = chain(x); the returned array belongs to the chain (valid until the next forward) */
  forward(x: Float64Array): Float64Array {
    this.fields[0].set(x);
    this.stages.forEach((s, i) => s.forward(this.fields[i], this.fields[i + 1]));
    return this.fields[this.stages.length];
  }

  /** output of stage i of the last forward (i = -1: the design variables) */
  field(i: number): Float64Array {
    return this.fields[i + 1];
  }

  /** dx = (∂ρ̄/∂x)ᵀ dρ̄ at the point of the last forward */
  backward(dRho: Float64Array, dx: Float64Array): void {
    let cur = this.g1, nxt = this.g2;
    cur.set(dRho);
    for (let i = this.stages.length - 1; i >= 0; i--) {
      this.stages[i].backward(cur, nxt);
      [cur, nxt] = [nxt, cur];
    }
    dx.set(cur);
  }
}

/**
 * Separable Gaussian density filter on the voxel grid: x̃ = G(x) / G(1), G a convolution with a Gaussian of
 * standard deviation σ (voxels), cut off at 3σ, applied as three 1D passes over the dense grid (outside the domain
 * zero). Normalised by the filtered indicator of the domain, so a uniform field stays uniform up to the boundary.
 * G is symmetric: backward is dx = G(dx̃ / G(1)). O(n·k) in time, no neighbour lists.
 */
export class GaussFilter implements Stage {
  readonly name = 'gauss';
  private readonly kernel: Float64Array;
  private readonly norm: Float64Array;
  private readonly a: Float64Array;
  private readonly b: Float64Array;

  constructor(private readonly nx: number, private readonly ny: number, private readonly nz: number,
    private readonly elCell: Int32Array, readonly sigma: number) {
    const r = sigma > 0.2 ? Math.ceil(3 * sigma) : 0;
    const k = new Float64Array(2 * r + 1);
    for (let i = -r; i <= r; i++) k[i + r] = r ? Math.exp(-(i * i) / (2 * sigma * sigma)) : 1;
    this.kernel = k;
    this.a = new Float64Array(nx * ny * nz);
    this.b = new Float64Array(nx * ny * nz);
    const n = elCell.length;
    this.norm = new Float64Array(n);
    const one = new Float64Array(n).fill(1);
    this.apply(one, this.norm);
  }

  /** out[e] = G(field)[cell of e] for a field given per element */
  private apply(inp: Float64Array, out: Float64Array) {
    const { a, b, elCell } = this;
    a.fill(0);
    for (let e = 0; e < elCell.length; e++) a[elCell[e]] = inp[e];
    this.pass(a, b, 1, this.nx);
    this.pass(b, a, this.nx, this.ny);
    this.pass(a, b, this.nx * this.ny, this.nz);
    for (let e = 0; e < elCell.length; e++) out[e] = b[elCell[e]];
  }

  /** 1D convolution along the axis with the given stride and length (zero outside) */
  private pass(src: Float64Array, dst: Float64Array, stride: number, len: number) {
    const k = this.kernel, r = (k.length - 1) >> 1, N = src.length;
    if (r === 0) { dst.set(src); return; }
    const span = stride * len;
    for (let base = 0; base < N; base += span) {
      // every line along the axis starts at base + o (o < stride)
      for (let o = 0; o < stride; o++) {
        const s0 = base + o;
        for (let i = 0; i < len; i++) {
          let s = 0;
          const lo = Math.max(0, i - r), hi = Math.min(len - 1, i + r);
          for (let j = lo; j <= hi; j++) s += k[j - i + r] * src[s0 + j * stride];
          dst[s0 + i * stride] = s;
        }
      }
    }
  }

  forward(inp: Float64Array, out: Float64Array): void {
    this.apply(inp, out);
    for (let e = 0; e < out.length; e++) out[e] /= this.norm[e];
  }

  backward(dOut: Float64Array, dIn: Float64Array): void {
    for (let e = 0; e < dOut.length; e++) dIn[e] = dOut[e] / this.norm[e];
    this.apply(dIn, dIn);
  }
}

/**
 * Linear-hat ("cone") density filter, weights max(0, R − distance) over the element centres (Bruns & Tortorelli
 * 2001; as in top88/top3d). Kept for the comparison with top3d and as a fallback; neighbour lists in CSR.
 */
export class ConeFilter implements Stage {
  readonly name = 'cone';
  private readonly ptr: Int32Array;
  private readonly idx: Int32Array;
  private readonly w: Float64Array;
  private readonly hs: Float64Array;

  constructor(nx: number, ny: number, nz: number, elCell: Int32Array, readonly radius: number) {
    const n = elCell.length;
    const cellEl = new Int32Array(nx * ny * nz).fill(-1);
    for (let e = 0; e < n; e++) cellEl[elCell[e]] = e;
    const offs: [number, number, number, number][] = [];
    const r = Math.ceil(radius) - 1;
    for (let k = -r; k <= r; k++) for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
      const d = Math.hypot(i, j, k);
      if (d < radius) offs.push([i, j, k, radius - d]);
    }
    const ptr = new Int32Array(n + 1), idx: number[] = [], w: number[] = [];
    for (let e = 0; e < n; e++) {
      const c = elCell[e];
      const ci = c % nx, cj = Math.floor(c / nx) % ny, ck = Math.floor(c / (nx * ny));
      for (const [i, j, k, wt] of offs) {
        const a = ci + i, b = cj + j, cc = ck + k;
        if (a < 0 || b < 0 || cc < 0 || a >= nx || b >= ny || cc >= nz) continue;
        const q = cellEl[a + nx * (b + ny * cc)];
        if (q < 0) continue;
        idx.push(q);
        w.push(wt);
      }
      ptr[e + 1] = idx.length;
    }
    this.ptr = ptr;
    this.idx = Int32Array.from(idx);
    this.w = Float64Array.from(w);
    this.hs = new Float64Array(n);
    for (let e = 0; e < n; e++) { let s = 0; for (let q = ptr[e]; q < ptr[e + 1]; q++) s += this.w[q]; this.hs[e] = s; }
  }

  forward(inp: Float64Array, out: Float64Array): void {
    const { ptr, idx, w, hs } = this;
    for (let e = 0; e < out.length; e++) {
      let s = 0;
      for (let q = ptr[e]; q < ptr[e + 1]; q++) s += w[q] * inp[idx[q]];
      out[e] = s / hs[e];
    }
  }

  backward(dOut: Float64Array, dIn: Float64Array): void {
    const { ptr, idx, w, hs } = this;
    dIn.fill(0);
    for (let e = 0; e < dOut.length; e++) {
      const g = dOut[e] / hs[e];
      for (let q = ptr[e]; q < ptr[e + 1]; q++) dIn[idx[q]] += w[q] * g;
    }
  }
}

/**
 * Smoothed Heaviside projection (Wang, Lazarov & Sigmund 2011):
 * x̂ = [tanh(βη) + tanh(β(x̃ − η))] / [tanh(βη) + tanh(β(1 − η))]; the sharpness β is raised during the run.
 */
export class Heaviside implements Stage {
  readonly name = 'heaviside';
  private deriv: Float64Array;

  constructor(n: number, public beta: number, public eta = 0.5) {
    this.deriv = new Float64Array(n);
  }

  forward(inp: Float64Array, out: Float64Array): void {
    const { beta, eta } = this;
    const a = Math.tanh(beta * eta), den = a + Math.tanh(beta * (1 - eta));
    for (let e = 0; e < inp.length; e++) {
      const th = Math.tanh(beta * (inp[e] - eta));
      out[e] = (a + th) / den;
      this.deriv[e] = (beta * (1 - th * th)) / den;
    }
  }

  backward(dOut: Float64Array, dIn: Float64Array): void {
    for (let e = 0; e < dOut.length; e++) dIn[e] = dOut[e] * this.deriv[e];
  }
}

/** Keep (tag 2) → 1, keep free (tag 3) → 0, design (tag 1) unchanged; fixed elements get no sensitivity. */
export class FixTags implements Stage {
  readonly name = 'fix';

  constructor(private readonly tags: Uint8Array) {}

  forward(inp: Float64Array, out: Float64Array): void {
    const t = this.tags;
    for (let e = 0; e < inp.length; e++) out[e] = t[e] === TAG_KEEP ? 1 : t[e] === TAG_VOID ? 0 : inp[e];
  }

  backward(dOut: Float64Array, dIn: Float64Array): void {
    const t = this.tags;
    for (let e = 0; e < dOut.length; e++) dIn[e] = t[e] === TAG_DESIGN ? dOut[e] : 0;
  }
}
