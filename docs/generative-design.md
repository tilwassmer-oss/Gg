# Generative design (v2): method, formulas and parameters

Developer documentation for the shape optimisation in BreakPoint ("Form optimieren"). The code is in
`src/core/topopt.ts` (loop), `src/core/gd/` (pipeline, MMA, stresses, set-up, geometry, 3MF, study), the worker
`src/worker/analysis.worker.ts` and the UI `src/app/App.tsx`, `DesignPanel.tsx`, `DesignSetupPanel.tsx` and
`StudyPanel.tsx`.

Out of scope in v2: manufacturing constraints (overhang, print direction, milling), self weight, non-linearity and
buckling in the optimisation, and B-rep output. The result of every optimisation is checked by the normal
analysis, which does include the print direction, layer adhesion and (optionally) buckling.

## 1. Design variables and domain

- One design variable `x_e ∈ [0, 1]` per voxel of the analysis grid (design grid = analysis grid, edge `h`).
- Element tags (`Uint8Array`, `gd/pipeline.ts`): `0` outside, `1` design, `2` keep (solid), `3` keep free (void).
  Only tag 1 is optimised. Tags 2 and 3 are set to 1 and 0 after the projection, and their sensitivities are
  dropped. Tag 3 wins over tag 2.
- Design space (`gd/setup.ts`): the part (default), the bounding box plus an offset, or an imported body.
- Keep zones:
  - automatic, around supports and loads, with a thickness in mm;
  - picked faces, with a thickness;
  - optionally the whole original surface.
- Keep-free zones: boxes and cylinders (TransformControls) or imported bodies.

## 2. Material model

SIMP with a fixed penalty:

```
E(ρ̄) = E₀ · (E_min + (1 − E_min) · ρ̄³),   E_min = 1e-6
```

- There is no penalty continuation; the sharpness comes from the projection (β).
- A smaller `E_min` makes the multigrid PCG converge badly.
- The optimisation is isotropic.

## 3. Density pipeline

```
x → F (Gauss filter) → x̃ → H (Heaviside) → x̂ → [slot for a manufacturing filter] → Fix (tags 2/3) → ρ̄
```

Each stage implements `forward(in)` and `backward(dOut)`, the chain rule. The stages are chained in
`gd/pipeline.ts` (`Chain`).

**Filter.** Separable Gaussian density filter:

- `σ = r_min / 2`, truncated at 3σ.
- Normalised by a filtered field of ones over the voxels with tag ≠ 0: `x̃ = G(x) / G(1)`.
- Backward: `dx = G(dx̃ / G(1))`, because G is symmetric.
- Cost is O(n·k) in three 1-D passes, with no neighbour lists. The cone filter is kept as a fallback.
- `r_min` in mm ("thinnest member"): default `max(3h, 1.5 mm)`. If `r_min < 2h`, the hint `rMinCoarse` is shown.

**Projection.** Wang, Lazarov & Sigmund (2011):

```
x̂ = [tanh(βη) + tanh(β(x̃ − η))] / [tanh(βη) + tanh(β(1 − η))],   η = 0.5
```

β continuation:

- β steps through 1 → 2 → 4 → 8 → 16.
- It steps every `min(40, (maxIter − 20)/5)` iterations, or earlier once `max|Δx| < 0.01`. The shorter interval
  in fast mode still reaches β = 16 with time to settle.
- The MMA asymptotes are reset at every step.

**Volume-preserving threshold (mode A).** A short run can end before the volume has settled after the last
β step. In that case η is moved by bisection so that the final design meets `V_f` exactly.

## 4. Optimiser: MMA

MMA after Svanberg (1987), in `gd/mma.ts` with `Float64Array`. The subproblem is solved through its dual, with m = 1.

| Parameter | Value |
|---|---|
| move | 0.2 (mode A), 0.05 (mode B) |
| initial asymptotes | 0.5 |
| asyinc / asydec | 1.2 / 0.7 |
| a0, a_i, c_i, d_i | 1, 0, 1000, 1 |

- The objective and constraint are scaled to O(1) by their values at iteration 0.
- The optimality-criteria method is kept as a fallback behind an option.

## 5. Objectives

| Mode | UI | Objective | Constraint |
|---|---|---|---|
| A | „Möglichst steif“ | `min Σ_k w_k · c_k / c_k⁰` | `V(ρ̄) / V_design ≤ V_f` |
| B | „Möglichst leicht“ | `min V(ρ̄) / V_design` | `c_n · PN(g) ≤ 1 / SF_target` |

`c_k = f_kᵀ u_k` per load case. Normalising by `c_k⁰` makes load cases of different size count equally. The
weights `w_k` default to 1.

### Mode B: stress constraint (`gd/stress.ts`)

**Stress per voxel.** The B matrix is taken at the hex8 centre, with a relaxed stress (qp relaxation against the
singular optimum):

```
σ_e = ρ̄_e^q · C₀ B u_e,   q = 0.5
```

**Failure index.** The Raghava criterion of the analysis is used: `g_e = σ_eq,e / σ_allow`, with

```
σ_eq = [ (r − 1) I₁ + √( (r − 1)² I₁² + 12 r J₂ ) ] / (2r)
```

- `r` is the compression-to-tension ratio of the material.
- `σ_allow` is the strength times the reduction from the material table.
- With r = 1 the criterion is von Mises.

**Aggregation.** A p-norm over all design voxels of all load cases, with P = 8 and the adaptive normalisation of
Le et al. (2010):

- `c_n = max g / PN(g)` from the previous iteration, damped: `c_n ← 0.5 c_n,new + 0.5 c_n,old`.
- Elements in the analysis exclusion zones (singular stresses at clamped edges and load edges) are masked out
  (`stressMask`). Keep elements count as well.

**Sensitivity.** An adjoint solve per load case and iteration with the same multigrid PCG. Compliance is
self-adjoint.

**Start.** `x = 0.5` in the design region.

**Step control (deviation, see §10).**

- A step that raises the aggregated stress strongly (`g > max(0.05, g_acc + 0.25)`) is taken back. The move limit
  is then halved, down to 0.005, at most six times in a row.
- After an accepted step the move limit grows again by a factor of 1.2.
- β is only raised while the design is feasible (`gB ≤ 0.02`).

## 6. Solver

The multigrid-preconditioned CG of the analysis (`core/fem.ts`):

- The hierarchy is built once. The coarse operators are re-weighted every iteration (`reweightHierarchy`).
- Warm start: each displacement and adjoint solve starts from the previous iteration's solution.
- Adaptive tolerance: 1e-3 for β ≤ 2, 1e-4 for β ≤ 8, 1e-6 at β = 16 and for the final design.

**Stop.** The run stops when β has reached its maximum, `max|Δx| < 0.01` and the constraint is met, each for
5 iterations in a row. At most 300 iterations ("Genau") or 150 ("Schnell").

**Resolution cap.**

| Mode | Maximum voxels |
|---|---|
| A | `TOPO_MAX_VOXELS` |
| B | 60 000 (two solves per iteration) |

**Symmetry.** One mirror map per plane through the centre of the design space. Sensitivities and densities are
averaged over mirror pairs. It is always offered; a hint appears when the supports and loads are not symmetric.

## 7. Geometry output (`gd/geometry.ts`, `gd/threemf.ts`)

1. **Iso surface** of ρ̄ (without the fix stage):
   - The field is sampled at cell centres and upsampled trilinearly by a factor of 2.
   - Marching tetrahedra: Kuhn decomposition of each cube into 6 tetrahedra.
   - The iso level is chosen by bisection so that the enclosed volume equals the volume of the voxels with ρ̄ ≥ 0.5.
2. **Taubin smoothing:** λ = 0.5, μ = −0.53, 10 passes. Vertices in keep cells (dilated by one cell) stay pinned.
3. **Boolean with manifold-3d** (WASM, Apache-2.0, loaded lazily in the worker):
   ```
   result = ((iso.simplify(h/4) − keep) ∪ (original ∩ keep)) − avoid
   ```
   - Holes and contact faces in keep zones stay as in the original.
   - Keep-free zones are cut out exactly.
   - The result is a closed 2-manifold.
   - If the original is not a closed solid, the iso surface is used alone (`geometry = 'noOriginal'`). If the
     Boolean fails, the result is `'failed'`.
4. **Export.**
   - STL as before.
   - 3MF with an own writer: `3D/3dmodel.model`, `[Content_Types].xml`, `_rels/.rels`, ZIP with CRC-32, deflated
     with `CompressionStream('deflate-raw')` where available, otherwise stored.
5. **Check.** "Form nachrechnen" and the automatic check use this mesh, at half the voxel size of the optimisation.
   Supports and loads are carried over (`transferDesign`).

## 8. Check and honesty

**Automatic check.** After every optimisation, the normal strength analysis runs on the final mesh in the
background. It uses the current settings, including print direction and layer adhesion. Its safety factor is the
real one. The optimisation only sees centre stresses on the coarser grid.

**Mode B below target.** If the checked SF is below `SF_target`, a hint is shown with the button "Mit strengerem
Ziel neu rechnen", which uses:

```
SF_target,new = SF_target² / SF_checked
```

**Limits in the UI:**

- No manufacturing constraints.
- Isotropic optimisation.
- No self weight.
- Members are about 3 voxels thick.
- The smoothed surface replaces the voxels.

## 9. Variant study (`gd/study.ts`, `StudyPanel.tsx`)

**Parameters.** Variants are the product of three lists, capped at 12 (loop order material → r_min → value):

- Mode A: `V_f ∈ {0.15, 0.25, 0.35, 0.5}`; mode B: `SF_target ∈ {1.5, 2, 3}`.
- `r_min`: automatic, plus optionally one more value.
- Materials from the table.

**Run.** A sequential queue on the main thread, with one worker per variant followed by its check.

- Cancelling keeps the finished variants; the rest can be resumed.
- Each variant stores:
  - mass = `(domain mass) · volumeSolid`;
  - relative stiffness = `c⁰ / c`;
  - the checked SF, the iterations and the run time;
  - a 256 px thumbnail (offscreen WebGL).

**Gallery.**

- A scatter of mass (x) against checked SF (y) with the Pareto front (minimise mass, maximise SF).
- Cards sortable by mass, SF or stiffness.
- A click opens the variant like a single optimisation (export, check).

**Project file (version 3).**

- ρ̄ is stored quantised to `Uint8` together with the grid, cells and tags; the whole file is gzipped.
- The surface is rebuilt when the variant is opened (iso surface, smoothing, Boolean).
- If the file would be larger than 50 MB, saving offers to keep only the Pareto variants.

## 10. Deviations from the v2 specification

| Specification | Implemented | Reason |
|---|---|---|
| Marching cubes | Marching tetrahedra (6 tets per cube) | No ambiguous cases, so the surface is always closed and oriented without the 256-case table. The 2× upsampling makes the extra triangles irrelevant after `simplify`. |
| Iso level 0.5 | Volume-matched level | At 0.5 the smoothed surface pinched thin diagonal members. On the bracket the stiffness of the check fell to 1/13 of the prediction; with the volume-matched level it was 1/2.4, about the same as the voxels. |
| `simplify` on the result | `simplify(h/4)` only on the iso part, before the Booleans | Simplifying after the Boolean turned bore holes into octagons and distorted keep-free cuts. |
| `MC ∪ (Original ∩ Keep)` | `(Iso − Keep) ∪ (Original ∩ Keep) − Avoid` | Otherwise the smoothed iso surface protrudes into holes of the keep region. The final subtraction makes the keep-free zones exact. |
| β up to 16 in both modes | Mode B stops at β = 8 | Beyond β = 8 the stress constraint becomes too non-linear for MMA: the safety factor oscillated and the run did not settle. |
| — | Mode B step control (reject and halve the move limit; β only when feasible) | Without it, single MMA steps at β ≥ 4 broke the stress constraint by factors of 2–5. |
| ρ̄ stored as Uint8 + gzip per variant | Uint8 in the project, gzip over the whole file | The project file is already gzipped as a whole; a second compression per variant brings nothing. |
| Study queue in the worker | Queue on the main thread, one worker run per variant | The check of each variant is a normal analysis in its own worker; the queue only orders them and survives a cancel. |

## 11. Run times

Measured on the bracket example (`Beispiel laden`, wall fixed, 50 N on the arm). Times are wall-clock, including
voxelisation, iso surface, Boolean and the automatic check.

**Node, one thread, per iteration, about 24 000 voxels:**

| Mode | Time per iteration |
|---|---|
| A | about 0.6 s |
| B | about 0.85 s (≈ 1.4× mode A: one adjoint solve and the stress evaluation) |

**Browser (headless Chromium in the CI container, software rendering, few cores; a desktop browser is typically
2–4× faster):**

| Case | Voxels | Time |
|---|---|---|
| Mode A, "Schnell" (150 iterations) | about 25 000 | about 6.5 min, check included |
| Mode B, "Schnell" | about 35 000 | about 11 min, check included |
| Study, 2 variants (25 / 35 %), mode A, "Schnell", resolution slider at 0.1 | – | about 9.5 min for both, checks included |

**Rough rule.** The time grows about linearly with the number of voxels (multigrid). "Genau" doubles the
iterations. A study takes the sum of its variants.

## 12. Tests

| Test | Covers |
|---|---|
| `tests/topopt.test.ts` | Mode A on cantilever/MBB beams; volume and stiffness of the iso surface against the full part. |
| `tests/gd.test.ts` | Pipeline and MMA gradients (finite differences), comparison with top3d (cantilever), tags. |
| `tests/gdsetup.test.ts` | Design space, keep/avoid zones, symmetry, migration of older set-ups. |
| `tests/gdstress.test.ts` | Raghava/p-norm sensitivities (finite differences); L-bracket in mode B, where the re-entrant corner is rounded and the SF is close to target. |
| `tests/gdgeometry.test.ts` | Iso surface closed and oriented; volume; Taubin pinning; exact keep holes and avoid cuts; 3MF ZIP/CRC. |
| `tests/gdstudy.test.ts`, `tests/project.test.ts` | Variant list and cap, Pareto front, quantisation, project round trip with study, older files without study. |

End-to-end scripts (`e2e/*.mjs`, run against `vite preview`):

- `design.mjs` (mode A, 3MF)
- `designlight.mjs` (mode B, check, stricter target)
- `gdsetup.mjs` (set-up, project)
- `study.mjs` (variant study, gallery, project round trip)

## Sources

- Bendsøe, M. P. & Sigmund, O. (2003). *Topology Optimization: Theory, Methods and Applications.* Springer.
- Svanberg, K. (1987). The method of moving asymptotes. *Int. J. Numer. Meth. Eng.* 24, 359–373.
- Wang, F., Lazarov, B. S. & Sigmund, O. (2011). On projection methods, convergence and robust formulations in
  topology optimization. *Struct. Multidisc. Optim.* 43, 767–784.
- Le, C., Norato, J., Bruns, T., Ha, C. & Tortorelli, D. (2010). Stress-based topology optimization for continua.
  *Struct. Multidisc. Optim.* 41, 605–620.
- Bruggi, M. (2008). On an alternative approach to stress constraints relaxation in topology optimization.
  *Struct. Multidisc. Optim.* 36, 125–141 (qp relaxation).
- Raghava, R., Caddell, R. M. & Yeh, G. S. Y. (1973). The macroscopic yield behaviour of polymers.
  *J. Mater. Sci.* 8, 225–232.
- Taubin, G. (1995). A signal processing approach to fair surface design. *SIGGRAPH '95*, 351–358.
- Treece, G. M., Prager, R. W. & Gee, A. H. (1999). Regularised marching tetrahedra. *Computers & Graphics* 23,
  583–598.
- Andrews, O. et al. manifold-3d (Apache-2.0), https://github.com/elalish/manifold.
