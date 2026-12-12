/** Result screen: rating, "what if" load slider, material comparison, advanced tabs, view toolbar. */
import { useMemo, useState } from 'preact/hooks';
import type { Limits } from '../core/evaluate';
import type { Material } from '../core/materials';
import { G_N_PER_KG, printable } from '../core/materials';
import type { Vec3 } from '../core/mesh';
import { compareMaterials, factors, nonlinearApplies, reactionsFor, type CaseSel, type Evaluation, type Stiffness } from '../core/whatif';
import { fmt, help, t, type Key } from '../i18n';
import type { Band } from '../core/convergence';
import type { PublicResult } from '../worker/analysis.worker';
import { Info } from './Info';
import { matName } from './materialText';
import { Icon } from './icons';
import {
  ADVANCED_FIELDS, BASIC_FIELDS, rampCss, SIGNED, UNIT, UTIL_STOPS, probeValues,
  type Axis, type Field, type FieldContext, type Probe,
} from './resultView';

export type ForceUnit = 'kg' | 'N';

export interface ViewState {
  /** load factor of the selected case (1 = as computed) */
  factor: number;
  caseSel: CaseSel;
  field: Field;
  deformed: boolean;
  /** draw the deformation 1:1 instead of exaggerated */
  trueScale: boolean;
  /** show supports and load arrows on the result */
  showBC: boolean;
  section: { axis: Axis; at: number; flip?: boolean } | null;
  /** manual colour range, null = automatic */
  scale: { min: number; max: number } | null;
  probeMode: boolean;
  /** shown load step of the non-linear analysis (index into data.nonlinear.steps), null = linear result */
  nlStep: number | null;
  /** show the buckling mode of the displayed case instead of the result */
  bkMode: boolean;
}

export const initialView = (): ViewState => ({
  factor: 1, caseSel: 0, field: 'vm', deformed: true, trueScale: false, showBC: false, section: null, scale: null, probeMode: false, nlStep: null, bkMode: false,
});

/** Automatic convergence band (review D2.3): the result and two extra voxel sizes, evaluated for the current scenario. */
export interface BandView {
  status: 'running' | 'done' | 'error';
  fraction: number;
  /** coarse → fine, `main` is the shown result */
  levels: { voxels: number; h: number; ev: Evaluation; main: boolean }[];
  /** band of the utilisation 1/SF and of the max displacement, once all levels are done */
  util: Band | null;
  disp: Band | null;
  /** the levels are compared without the local refinement (it was possible at some voxel sizes only) */
  plain?: boolean;
}

/** The lower edge of the band must be this much below the result before it is shown (grid scatter). */
const BAND_SHOW = 0.05;

const fmtSf = (sf: number) => (Number.isFinite(sf) ? fmt(sf, 2) : '∞');
/** Materials in the comparison: by default only the category of the current one (PLA vs. steel helps nobody). */
export function comparedMaterials(list: Material[], current: Material, all: boolean): Material[] {
  return all ? list : list.filter((m) => m.category === current.category);
}

/** Symbol per traffic-light colour, so the rating does not rely on colour alone (review D5.3). */
export const RATING_ICON = { green: 'check', yellow: 'warn', red: 'close' } as const;

export function fmtForce(kg: number, unit: ForceUnit): string {
  if (unit === 'N') {
    const n = kg * G_N_PER_KG;
    return `${fmt(n, n < 100 ? 1 : 0)} N`;
  }
  return `${fmt(kg, kg < 10 ? 2 : 1)} kg`;
}
function fmtStiffness(k: Stiffness): string {
  if (!k) return '–';
  if (k.kind === 'force') return `${fmt(k.NPerMm, k.NPerMm < 10 ? 2 : 0)} N/mm`;
  return `${fmt(k.NmPerDeg, k.NmPerDeg < 1 ? 3 : 2)} N·m/°`;
}

export type SaveKind = 'project' | 'projectLight' | 'report' | 'image' | 'values';
const SAVE_OPTIONS: { kind: SaveKind; icon: Parameters<typeof Icon>[0]['name'] }[] = [
  { kind: 'project', icon: 'save' }, { kind: 'projectLight', icon: 'download' }, { kind: 'report', icon: 'doc' },
  { kind: 'image', icon: 'camera' }, { kind: 'values', icon: 'table' },
];

/** "Save" with a choice of formats: project with/without result, report, picture, values. */
function SaveMenu(props: { onSave: (kind: SaveKind) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div class="save-wrap">
      <button class="primary with-ic" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="save" size={18} />{t('save.title')}<Icon name="chevron" size={16} class={`save-chev ${open ? 'open' : ''}`} />
      </button>
      {open && (
        <div class="save-menu" role="menu">
          {SAVE_OPTIONS.map((o) => (
            <button role="menuitem" class="save-item" onClick={() => { setOpen(false); props.onSave(o.kind); }}>
              <Icon name={o.icon} size={18} />
              <span><strong>{t(`save.${o.kind}` as Key)}</strong><small>{t(`save.${o.kind}Help` as Key)}</small></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Accuracy line from the convergence band (result panel and report); null while there is nothing to say. */
export function accuracyNote(band: BandView | null, ev: Evaluation, times: number, advanced: boolean):
  { kind: 'running' | 'singular' | 'band' | 'stable'; text: string } | null {
  // the band belongs to the linear stress check; a rating on the non-linear failure load is not covered by it
  if (!band || band.status === 'error' || ev.failsUnderOwnWeight || !Number.isFinite(ev.safetyFactor) || ev.basis === 'nonlinear') return null;
  if (band.status === 'running') return { kind: 'running', text: t('band.running') };
  const ub = band.util;
  if (!ub) return null;
  if (ub.kind === 'diverging') return { kind: 'singular', text: help('band.singular', !advanced) };
  // band in terms of the safety factor (SF = 1 / utilisation)
  const u0 = 1 / ev.safetyFactor;
  if (u0 > 0 && ub.hi > u0 * (1 + BAND_SHOW)) {
    const sfLo = ub.hi === Infinity ? 0 : 1 / ub.hi, sfHi = ub.lo > 0 ? 1 / ub.lo : Infinity;
    const timesLo = (times * u0) / ub.hi;
    return {
      kind: 'band',
      text: advanced ? t('band.range', { lo: fmtSf(sfLo), hi: fmtSf(sfHi) }) : t('band.lower', { f: fmt(timesLo, timesLo < 10 ? 1 : 0) }),
    };
  }
  return { kind: 'stable', text: t('band.stable') };
}

/** Plain-language summary of a result (shared by the result panel and the saved report). */
export function describeResult(res: PublicResult, ev: Evaluation, view: ViewState, _advanced: boolean, unit: ForceUnit) {
  const d = res.data;
  const cases = d.base.cases;
  const sel = view.caseSel;
  const caseInfo = cases[typeof sel === 'number' ? sel : ev.caseIndex];
  // kg/N for pure force cases, otherwise a factor in %
  const inForce = sel !== 'envelope' && caseInfo.hasLoad && caseInfo.totalKg > 0 && caseInfo.torqueNmm === 0;
  const hf = ev.holdsFactor;
  // how many times the load set the part takes before it may break
  const times = hf !== null && Number.isFinite(hf) ? hf : ev.safetyFactor;
  const load = (() => {
    if (sel === 'envelope') return t('result.loadCases', { n: cases.length });
    const parts: string[] = [];
    const amount = (l: number) => [
      caseInfo.totalKg > 0 ? fmtForce(caseInfo.totalKg * l, unit) : '',
      caseInfo.torqueNmm > 0 ? `${fmt((caseInfo.torqueNmm / 1000) * l, 2)} N·m` : '',
    ].filter(Boolean).join(' + ');
    const now = amount(1);
    if (now) parts.push(now);
    if (d.base.selfWeight) parts.push(t('result.selfWeight'));
    if (!parts.length) return null;
    const v = parts.join(' + ');
    return t('result.loadUsed', { v });
  })();
  // "breaks" only when even the expected failure load (without reduction) lies below the load
  const xTimes = ev.expectedFactor ?? times;
  const vkey = ev.failsUnderOwnWeight ? 'own' : ev.rating === 'red' ? (xTimes < 1 ? 'breaks' : 'red') : ev.rating;
  // allowed load (with the material's reduction): what the rating rests on
  const breakAt = hf === null || !Number.isFinite(hf) || ev.failsUnderOwnWeight ? null
    : ev.holdsKg !== null && inForce ? t('result.allowedAt', { v: fmtForce(ev.holdsKg, unit) }) : t('result.allowedAtPct', { v: fmt(hf * 100, 0) });
  // expected failure load (without reduction) and what it comes from
  const xf = ev.expectedFactor;
  const basisKey: Key = ev.governing === 'buckling' ? 'result.basis.buckling' : ev.basis === 'nonlinear' ? 'result.basis.nonlinear' : 'result.basis.linear';
  const expected = xf === null || !Number.isFinite(xf) || ev.failsUnderOwnWeight ? null
    : t(ev.expectedKg !== null && inForce ? 'result.expected' : 'result.expectedPct', {
      v: ev.expectedKg !== null && inForce ? fmtForce(ev.expectedKg, unit) : fmt(xf * 100, 0), b: t(basisKey),
    });
  const rf = ev.recommendedFactor;
  const rec = rf === null || !Number.isFinite(rf) || hf === null || !Number.isFinite(hf) || ev.failsUnderOwnWeight ? null
    : ev.recommendedKg !== null && inForce ? t('result.recForce', { v: fmtForce(ev.recommendedKg, unit) }) : t('result.recFactor', { v: fmt(rf * 100, 0) });
  // the same three figures as bare values for the figure tiles of the result panel
  const tiles = {
    expected: expected === null ? null : ev.expectedKg !== null && inForce ? fmtForce(ev.expectedKg, unit) : `${fmt(xf! * 100, 0)} %`,
    allowed: breakAt === null ? null : ev.holdsKg !== null && inForce ? fmtForce(ev.holdsKg, unit) : `${fmt(hf! * 100, 0)} %`,
    rec: rec === null ? null : ev.recommendedKg !== null && inForce ? fmtForce(ev.recommendedKg, unit) : `${fmt(rf! * 100, 0)} %`,
    basis: t(basisKey),
  };
  return {
    load, times, vkey, inForce, breakAt, rec, expected, tiles,
    title: t(`verdict.${vkey}` as Key),
    text: t(`verdict.${vkey}Text` as Key, { f: fmt(times, times < 10 ? 1 : 0), p: fmt((vkey === 'breaks' ? xTimes : times) * 100, 0) }),
  };
}

/** relative deflection (max displacement / part diagonal) above which linear small-strain theory gets unreliable */
const BIG_DEFORM = 0.03;

export function ResultPanel(props: {
  result: PublicResult;
  ev: Evaluation;
  view: ViewState;
  onView: (v: ViewState) => void;
  advanced: boolean;
  unit: ForceUnit;
  material: Material;
  materials: Material[];
  limits: Limits;
  printVec: Vec3 | null;
  /** computed with the experimental walls & infill model */
  infill: boolean;
  supportNames: string[];
  probes: Probe[];
  onProbes: (p: Probe[]) => void;
  fieldContext: FieldContext;
  displayCase: number;
  band: BandView | null;
  onMaterial: (id: string) => void;
  onBack: () => void;
  /** highlight the surface the voxels do not represent */
  showUnmapped: boolean;
  onShowUnmapped: (on: boolean) => void;
  onSave: (kind: SaveKind) => void;
  onCsv: () => void;
  /** way into the generative design (or back to it for an optimised shape) */
  bridge?: { text: string; label: string; act: () => void } | null;
}) {
  const { result: res, ev, view, advanced, unit } = props;
  const d = res.data;
  const cases = d.base.cases;
  const bigDeform = ev.maxDisplacement / (d.grid.h * Math.hypot(d.grid.nx, d.grid.ny, d.grid.nz));
  const sel = view.caseSel;
  const caseInfo = cases[typeof sel === 'number' ? sel : ev.caseIndex];
  // limit loads in kg/N for pure force cases, otherwise as a factor in %
  const inForce = sel !== 'envelope' && caseInfo.hasLoad && caseInfo.totalKg > 0 && caseInfo.torqueNmm === 0;
  const anyLoad = cases.some((c) => c.hasLoad);
  const [showAllMat, setShowAllMat] = useState(false);
  const [allCategories, setAllCategories] = useState(false);
  const scen = { limits: props.limits, caseIndex: sel, factor: view.factor, printDir: props.printVec };
  // several materials (review D2.4): no comparison – swapping the main material needs a new analysis
  const parts = d.base.parts ?? [];
  const shown = parts.length ? [] : comparedMaterials(props.materials, props.material, allCategories);
  // the print direction (layer check) only applies to plastics
  // every row on the same (linear) basis: the non-linear result belongs to the computed material only
  const rows = useMemo(() => shown.map((m) => compareMaterials(d, [m], { ...scen, linearOnly: true, printDir: printable(m) ? props.printVec : null })[0]),
    [res, shown.map((m) => m.id).join(), props.materials, view.factor, sel, props.limits, props.printVec]);

  const desc = describeResult(res, ev, view, advanced, unit);
  const { times } = desc;
  const acc = accuracyNote(props.band, ev, times, advanced);
  const accuracy = () => {
    if (!acc) return null;
    if (acc.kind === 'running') return <p class="accuracy muted"><span class="spinner" />{acc.text}</p>;
    const info = <Info text={help('band.help', !advanced)} />;
    if (acc.kind === 'singular') return <p class="accuracy warn"><Icon name="warn" size={14} />{acc.text}{info}</p>;
    if (acc.kind === 'band') return <p class="accuracy"><Icon name="range" size={14} />{acc.text}{info}</p>;
    return <p class="accuracy ok"><Icon name="check" size={14} />{acc.text}{info}</p>;
  };
  const ub = props.band?.util ?? null;
  const sfLo = ub ? (ub.hi === Infinity ? 0 : 1 / ub.hi) : null;
  const sfHi = ub ? (ub.lo > 0 ? 1 / ub.lo : Infinity) : null;
  const half = Math.abs(props.limits.green - 2) < 1e-9;
  const loadText = () => desc.load;
  // warnings collected below the verdict instead of inside it
  const notes: preact.ComponentChildren[] = res.warnings.map((w) => w === 'unmapped' ? (
    <>
      {t('warn.unmapped', { pct: fmt((res.unmapped?.share ?? 0) * 100, 1), h: fmt(res.voxelSize / 2, 2) })}{' '}
      {res.unmapped && (
        <label class="check inline"><input type="checkbox" checked={props.showUnmapped} onChange={(e) => props.onShowUnmapped((e.target as HTMLInputElement).checked)} /> {t('warn.unmappedShow')}</label>
      )}
    </>
  ) : t(`warn.${w}` as Key));
  if (bigDeform > BIG_DEFORM) notes.push(t('result.bigDeform', { pct: fmt(bigDeform * 100, 0) }));
  const valuesTable = (
    <section>
      <table class="values">
        <tbody>
          <tr><td>{t('result.maxStress')} <Info text={help('result.maxStressHelp', !advanced)} /></td><td>{fmt(ev.maxStress, 2)} MPa</td></tr>
          <tr><td>{t('result.allowable')} <Info text={help('result.allowableHelp', !advanced)} /></td><td>{fmt(ev.allowable, 1)} MPa</td></tr>
          {ev.maxLayerStress !== null && (
            <tr><td>{t('layer.stress')}</td><td>{fmt(ev.maxLayerStress, 2)} / {fmt(ev.layerAllowable!, 1)} MPa</td></tr>
          )}
          <tr><td>{t('result.disp')}</td><td>{fmt(ev.maxDisplacement, 3)} mm</td></tr>
          {advanced && <tr><td>{t('result.sf')} <Info text={help('result.sfHelp', !advanced, { green: fmt(props.limits.green, 1), yellow: fmt(props.limits.yellow, 1) })} /></td><td>{fmtSf(ev.safetyFactor)}{ub && (
            <span class="muted small"> {ub.kind === 'diverging' ? t('band.singularShort') : `(${fmtSf(sfLo!)}–${fmtSf(sfHi!)})`}</span>
          )}</td></tr>}
          {advanced && <tr><td>{t('result.stiffness')} <Info text={t('result.stiffnessHelp')} /></td><td>{fmtStiffness(ev.stiffness)}</td></tr>}
          <tr><td>{t('result.mass')}</td><td>{fmt(ev.massG, 1)} g</td></tr>
        </tbody>
      </table>
    </section>
  );

  return (
    <div class="result-panel">
      <div class="result-head">
        <button class="back with-ic" onClick={props.onBack}><Icon name="back" size={16} />{t('result.back')}</button>
      </div>

      {cases.length > 1 && (
        <div class="seg cases" role="group" aria-label={t('cases.title')}>
          {cases.map((c, i) => (
            <button class={sel === i ? 'on' : ''} onClick={() => props.onView({ ...view, caseSel: i })}>{t('cases.short', { n: c.name })}</button>
          ))}
          <button class={sel === 'envelope' ? 'on' : ''} onClick={() => props.onView({ ...view, caseSel: 'envelope' })}>{t('cases.envelope')}</button>
          <Info text={t('cases.help')} align="right" />
        </div>
      )}

      {props.infill && (
        <p class="exp-note"><span class="exp-badge">{t('print.experimental')}</span>{t('result.infillNote')}
          <Info text={help('print.fillExperimental', !advanced)} align="right" /></p>
      )}
      <section class={`verdict ${ev.rating}`}>
        {loadText() && <p class="load-used"><Icon name="loads" size={15} />{loadText()}</p>}
        <div class="light">
          {(['red', 'yellow', 'green'] as const).map((c) => (
            <span class={`lamp ${c} ${ev.rating === c ? 'on' : ''}`}>{ev.rating === c && <Icon name={RATING_ICON[c]} size={14} />}</span>
          ))}
          <strong class="verdict-title">{desc.title}</strong>
        </div>
        <p class="verdict-text">
          {desc.text}
        </p>
        {desc.tiles.allowed && (
          <div class="figures">
            {desc.tiles.rec && (
              <div class="figure rec">
                <span class="fig-label">{t('result.tile.rec')}<Info text={half ? help('result.recHelpHalf', !advanced) : help('result.recHelp', !advanced, { g: fmt(props.limits.green, 1) })} /></span>
                <strong>{desc.tiles.rec}</strong>
              </div>
            )}
            <div class="figure allow">
              <span class="fig-label">{t('result.tile.allowed')}<Info text={help('result.allowedHelp', !advanced, { r: fmt(props.material.reduction, 2) })} /></span>
              <strong>{desc.tiles.allowed}</strong>
            </div>
            {desc.tiles.expected && (
              <div class="figure break">
                <span class="fig-label">{t('result.tile.expected')}<Info text={help('result.expectedHelp', !advanced)} align="right" /></span>
                <strong>{desc.tiles.expected}</strong>
              </div>
            )}
          </div>
        )}
        {accuracy()}
        {sel === 'envelope' && <p class="muted small">{t('cases.governing', { n: cases[ev.caseIndex].name })}</p>}
        {ev.governing === 'layer' && <p class="warn">{t('layer.governs')}</p>}
        {ev.governing === 'buckling' && <p class="warn">{t('bk.governs')}</p>}
        {ev.basis === 'nonlinear' && ev.governing !== 'buckling' && <p class="muted small">{t('result.nlBasis')}</p>}
      </section>

      {notes.length > 0 && (
        <ul class="notes">
          {notes.map((n) => <li><Icon name="warn" size={14} /><span>{n}</span></li>)}
        </ul>
      )}

      {advanced && anyLoad && (d.buckling || d.nonlinear) && <ChecksSection d={d} ev={ev} unit={unit} material={props.material} printVec={props.printVec} advanced={advanced} />}

      {d.buckling && anyLoad && <BucklingSection d={d} ev={ev} view={view} onView={props.onView} unit={unit} material={props.material} advanced={advanced} />}

      {d.nonlinear && <NonlinearSection d={d} view={view} onView={props.onView} unit={unit} material={props.material} printVec={props.printVec} advanced={advanced} />}

      {parts.length > 0 ? (
        <section>
          <h3>{t('parts.title')} <Info text={help('parts.help', !advanced)} /></h3>
          <table class="compare parts">
            <tbody>
              <tr class="current"><td>{t('parts.main')}</td><td>{matName(props.material)}</td></tr>
              {parts.map((p) => <tr><td>{p.name}</td><td>{matName(p.material)}</td></tr>)}
            </tbody>
          </table>
        </section>
      ) : (
        <Fold cls="compare-fold" title={d.nonlinear ? t('compare.titleLinear') : t('compare.title')} info={help('compare.help', !advanced)}
          summary={t('compare.sum', { n: rows.length - 1 })}>
        {d.nonlinear && <p class="muted small">{t('compare.nlNote', { m: matName(props.material) })}</p>}
        <table class="compare">
          <thead>
            <tr><th>{t('material.name')}</th><th>{advanced ? t('compare.sf') : t('compare.reserve')}</th><th>{t('compare.holds')}</th><th>{t('compare.disp')}</th></tr>
          </thead>
          <tbody>
            {rows.filter((r) => showAllMat || r.material.id === props.material.id).map((r) => (
              <tr class={`${r.material.id === props.material.id ? 'current' : ''}`} title={t('compare.pick')} onClick={() => props.onMaterial(r.material.id)}>
                <td><span class={`chip mark ${r.rating}`} title={t(`verdict.${r.rating}` as Key)}><Icon name={RATING_ICON[r.rating]} size={10} /></span>{matName(r.material)}</td>
                <td>{advanced ? fmtSf(r.safetyFactor) : r.holdsFactor !== null && Number.isFinite(r.holdsFactor) ? `${fmt(r.holdsFactor, 1)}×` : fmtSf(r.safetyFactor)}</td>
                <td>{r.holdsFactor === null ? '–' : r.failsUnderOwnWeight ? '0' : !Number.isFinite(r.holdsFactor) ? '∞'
                  : r.holdsKg !== null && inForce ? fmtForce(r.holdsKg, unit) : `${fmt(r.holdsFactor * 100, 0)} %`}</td>
                <td>{fmt(r.maxDisplacement, 2)} mm</td>
              </tr>
            ))}
          </tbody>
        </table>
        <button class={`disclose ${showAllMat ? 'open' : ''}`} aria-expanded={showAllMat} onClick={() => setShowAllMat(!showAllMat)}>
          {showAllMat ? t('compare.less') : t('compare.more', { n: rows.length - 1 })}
        </button>
        {showAllMat && props.materials.some((m) => m.category !== props.material.category) && (
          <label class="check small"><input type="checkbox" checked={allCategories}
            onChange={(e) => setAllCategories((e.target as HTMLInputElement).checked)} />{t('compare.allCategories')}</label>
        )}
        </Fold>
      )}

      <Fold cls="values-fold" title={t('result.showValues')} summary={`${fmt(ev.maxStress, 1)} MPa · ${fmt(ev.maxDisplacement, 2)} mm`}>
        {valuesTable}
      </Fold>
      {advanced && (
        <Fold cls="probes-fold" title={t('tab.probes')} summary={props.probes.length ? String(props.probes.length) : undefined}>
          <ProbeTab {...props} />
        </Fold>
      )}
      {advanced && (
        <Fold cls="reactions-fold" title={t('tab.reactions')}>
          <ReactionTab {...props} />
        </Fold>
      )}
      {advanced && (
        <Fold cls="details-fold" title={t('tab.details')} summary={`${fmt(res.seconds, 1)} s`}>
          <table class="values">
            <tbody>
              <tr><td>{t('details.voxels')}</td><td>{res.voxels.toLocaleString()}</td></tr>
              <tr><td>{t('details.size')}</td><td>{fmt(res.voxelSize, 3)} mm</td></tr>
              <tr><td>{t('details.dofs')}</td><td>{res.dofs.toLocaleString()}</td></tr>
              <tr><td>{t('details.iterations')}</td><td>{res.iterations}</td></tr>
              <tr><td>{t('details.time')}</td><td>{fmt(res.seconds, 1)} s</td></tr>
              <tr><td>{t('details.threads')} <Info text={t('details.threadsHelp')} /></td><td>{res.threads ?? 1}</td></tr>
              {d.nonlinear && (
                <tr><td>{t('details.nl')}</td><td>{t('nl.stats', {
                  steps: d.nonlinear.curve.length - 1, iter: d.nonlinear.iterations, time: fmt(d.nonlinear.seconds, 1),
                })}</td></tr>
              )}
              {res.data.base.refine && (
                <tr>
                  <td>{t('details.refine')} <Info text={t('details.refineHelp')} /></td>
                  <td>{'skipped' in res.data.base.refine
                    ? t(`details.refineSkipped.${res.data.base.refine.skipped}` as Key)
                    : t('details.refineDone', {
                      h: fmt(res.data.refine?.h ?? 0, 3), voxels: res.data.base.refine.voxels.toLocaleString(), time: fmt(res.data.base.refine.seconds, 1),
                    })}</td>
                </tr>
              )}
            </tbody>
          </table>
          <h3>{t('conv.title')} <Info text={t('conv.help')} /></h3>
          {props.band && <ConvTable band={props.band} />}
        </Fold>
      )}

      {props.bridge && (
        <div class="app-bridge">
          <span>{props.bridge.text}</span>
          <button class="link with-ic" data-to-gd onClick={props.bridge.act}>{props.bridge.label}<Icon name="forward" size={14} /></button>
        </div>
      )}
      <section class="actions">
        <SaveMenu onSave={props.onSave} />
        <small class="details">
          {t('result.details', { voxels: res.voxels.toLocaleString(), h: fmt(res.voxelSize, 2), time: fmt(res.seconds, 1) })}
        </small>
      </section>
    </div>
  );
}

/**
 * All computed checks of the shown case side by side, each with its failure load without reduction and what it means;
 * the one the rating rests on is marked. Shown when buckling or the non-linear analysis were computed.
 */
function ChecksSection(props: { d: PublicResult['data']; ev: Evaluation; unit: ForceUnit; material: Material; printVec: Vec3 | null; advanced: boolean }) {
  const { d, ev } = props;
  const info = d.base.cases[ev.caseIndex];
  if (!info?.hasLoad) return null;
  const inForce = info.totalKg > 0 && info.torqueNmm === 0;
  const amount = (f: number) => (!Number.isFinite(f) ? '∞' : inForce ? fmtForce(f * info.totalKg, props.unit) : `${fmt(f * 100, 0)} %`);
  const red = props.material.reduction;
  const rows: { key: string; label: string; value: string; note: string; governs: boolean }[] = [];
  const lin = ev.linearHoldsFactor;
  if (lin !== null) {
    rows.push({
      key: 'lin', label: t('checks.linear'), value: red > 0 ? amount(lin / red) : '–', note: t('checks.linearNote'),
      governs: ev.basis === 'linear' && ev.governing !== 'buckling',
    });
  }
  if (d.buckling && ev.bucklingFactor !== undefined) {
    const f = ev.bucklingFactor;
    rows.push({ key: 'bk', label: t('checks.buckling'), value: f === null ? '–' : amount(f), note: f === null ? t('checks.bucklingNone') : t('checks.bucklingNote'), governs: ev.governing === 'buckling' });
  }
  const nl = d.nonlinear;
  if (nl && nl.caseIndex === ev.caseIndex) {
    const applies = nonlinearApplies(d, props.material, props.printVec);
    const last = nl.curve[nl.curve.length - 1];
    const value = !applies ? '–' : nl.failure === 'ownWeight' ? amount(0) : nl.failure === 'none' || nl.failFactor === null ? `> ${amount(last?.factor ?? 0)}` : amount(nl.failFactor);
    rows.push({
      key: 'nl', label: t(nl.plastic ? 'checks.nl' : 'checks.nlGeo'), value,
      note: applies ? t(`checks.nl.${nl.failure}` as Key) : t('checks.nlOther'),
      governs: ev.basis === 'nonlinear' && ev.governing !== 'buckling',
    });
  }
  if (rows.length < 2) return null;
  return (
    <section class="checks">
      <h3>{t('checks.title')} <Info text={help('checks.help', !props.advanced)} /></h3>
      <table class="checks-table">
        <thead><tr><th>{t('checks.col.check')}</th><th>{t('checks.col.fails')}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} class={r.governs ? 'gov' : ''}>
              <td><span class="ck-label">{r.label}{r.governs && <span class="ck-badge">{t('checks.governs')}</span>}</span><small class="muted">{r.note}</small></td>
              <td class="ck-value">{r.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p class="muted small">{t('checks.foot', { r: fmt(red, 2) })}</p>
    </section>
  );
}

/** Non-linear analysis: failure load, load–deflection curve and the load step shown in the 3D view. */
function BucklingSection(props: {
  d: PublicResult['data']; ev: Evaluation; view: ViewState; onView: (v: ViewState) => void; unit: ForceUnit; material: Material; advanced: boolean;
}) {
  const { d, ev, view } = props;
  const info = d.base.cases[ev.caseIndex];
  if (!info?.hasLoad || ev.bucklingFactor === undefined) return null;
  const inForce = info.totalKg > 0 && info.torqueNmm === 0;
  const amount = (f: number) => (inForce ? fmtForce(f * info.totalKg, props.unit) : `${fmt(f * 100, 0)} %`);
  const f = ev.bucklingFactor;
  return (
    <Fold cls="bk" title={t('bk.title')} summary={f === null ? '–' : amount(f)} info={help('bk.help', !props.advanced)}>
      {f === null ? <p class="muted">{t('bk.none')}</p> : (
        <>
          <p>{t('bk.critical', { v: amount(f) })}</p>
          <label class="check"><input type="checkbox" checked={view.bkMode}
            onChange={(e) => props.onView({ ...view, bkMode: (e.target as HTMLInputElement).checked, nlStep: null })} /> {t('bk.showMode')}</label>
          {view.bkMode && <p class="muted small">{t('bk.modeNote')}</p>}
        </>
      )}
    </Fold>
  );
}

function NonlinearSection(props: {
  d: PublicResult['data']; view: ViewState; onView: (v: ViewState) => void; unit: ForceUnit; material: Material; printVec: Vec3 | null; advanced: boolean;
}) {
  const { d, view } = props;
  const nl = d.nonlinear!;
  const info = d.base.cases[nl.caseIndex];
  const inForce = info.totalKg > 0 && info.torqueNmm === 0;
  const amount = (f: number) => (inForce ? fmtForce(f * info.totalKg, props.unit) : `${fmt(f * 100, 0)} %`);
  const same = nonlinearApplies(d, props.material, props.printVec);
  const last = nl.curve[nl.curve.length - 1];
  const failText = nl.failure === 'ownWeight' ? t('nl.own')
    : nl.failFactor === null || nl.failure === 'none' ? t('nl.none', { v: amount(last?.factor ?? 0) })
    : t(`nl.failAt.${nl.failure}` as Key, { v: amount(nl.failFactor) });
  // curve: displacement (x) over load (y), with the linear line through the first step
  const W = 280, H = 150, P = 30;
  const pts = nl.curve;
  const xMax = Math.max(1e-9, ...pts.map((c) => c.disp));
  const yTop = Math.max(1e-9, nl.failFactor ?? 0, ...pts.map((c) => c.factor));
  const X = (v: number) => P + ((W - P - 8) * v) / xMax, Y = (f: number) => H - P + 6 - ((H - P - 4) * f) / yTop;
  const first = pts.find((c) => c.factor > 0 && c.disp > 0);
  const k = first ? first.disp / first.factor : 0;
  const d0 = pts[0]?.disp ?? 0;
  const linEnd = k > 0 ? Math.min(yTop, (xMax - d0) / k) : 0;
  const sel = view.nlStep;
  const step = sel !== null ? nl.steps[sel] : null;
  const stepPt = step ? pts.reduce((b, c) => (Math.abs(c.factor - step.factor) < Math.abs(b.factor - step.factor) ? c : b), pts[0]) : null;
  return (
    <Fold cls="nl" title={t('nl.title')} summary={nl.failure === 'ownWeight' ? amount(0) : nl.failFactor === null || nl.failure === 'none' ? `> ${amount(last?.factor ?? 0)}` : amount(nl.failFactor)}
      info={help('nl.help', !props.advanced)}>
      <p class={`nl-fail ${nl.failure}`}><Icon name={nl.failure === 'none' ? 'check' : 'warn'} size={14} />{failText}
        {nl.failure === 'collapse' && <Info text={t('nl.collapseHelp')} />}</p>
      {nl.bracket && nl.failFactor !== null && <p class="muted small">{t('nl.bracket', { lo: amount(nl.bracket[0]), hi: amount(nl.bracket[1]) })} <Info text={t('nl.bracketHelp')} /></p>}
      {!same && <p class="warn">{t('nl.otherMaterial')}</p>}
      {nl.plastic && last && <p class="muted small">{t('nl.maxPeeq', { v: fmt(last.maxPeeq * 100, 2) })}</p>}
      {pts.length > 1 && (
        <svg class="nl-curve" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('nl.curve')}>
          <line x1={P} y1={H - P + 6} x2={W - 4} y2={H - P + 6} class="axis" />
          <line x1={P} y1={H - P + 6} x2={P} y2={4} class="axis" />
          {k > 0 && <line x1={X(d0)} y1={Y(0)} x2={X(d0 + k * linEnd)} y2={Y(linEnd)} class="lin" />}
          <polyline points={pts.map((c) => `${X(c.disp).toFixed(1)},${Y(c.factor).toFixed(1)}`).join(' ')} class="nlc" />
          {nl.failFactor !== null && nl.failure !== 'none' && (
            <line x1={P} y1={Y(nl.failFactor)} x2={W - 4} y2={Y(nl.failFactor)} class="fail" />
          )}
          {stepPt && <circle cx={X(stepPt.disp)} cy={Y(stepPt.factor)} r={4} class="sel" />}
          <text x={P - 4} y={10} text-anchor="end">{inForce ? (props.unit === 'N' ? 'N' : 'kg') : '%'}</text>
          <text x={P - 4} y={Y(yTop) + 12} text-anchor="end">{inForce ? fmt(yTop * info.totalKg * (props.unit === 'N' ? G_N_PER_KG : 1), 0) : fmt(yTop * 100, 0)}</text>
          <text x={W - 4} y={H - 4} text-anchor="end">{fmt(xMax, xMax < 1 ? 2 : 1)} mm</text>
          {k > 0 && <text x={X(d0 + k * linEnd) - 4} y={Math.max(12, Y(linEnd) + 12)} text-anchor="end" class="lin-label">{t('nl.curveLinear')}</text>}
        </svg>
      )}
      {nl.steps.length > 0 && (
        <label class="row nl-view">{t('nl.view')}
          <select value={sel === null ? '' : String(sel)}
            onChange={(e) => { const v = (e.target as HTMLSelectElement).value; props.onView({ ...view, nlStep: v === '' ? null : +v, bkMode: false }); }}>
            <option value="">{t('nl.viewLinear')}</option>
            {nl.steps.map((st, i) => <option value={String(i)}>{t('nl.viewStep', { i: i + 1, v: amount(st.factor) })}</option>)}
          </select>
        </label>
      )}
      {sel !== null && <p class="muted small">{t('nl.stepNote')}</p>}
    </Fold>
  );
}

function ConvTable({ band }: { band: BandView }) {
  const u = band.util;
  const pct = (b: Band) => fmt(b.spread * 100, 0);
  return (
    <>
      {band.status === 'running' && (
        <div class="progress"><div class="bar"><div style={{ width: `${Math.round(band.fraction * 100)}%` }} /></div></div>
      )}
      {band.status === 'error' && <p class="muted">{t('conv.error')}</p>}
      {band.plain && <p class="muted small">{t('conv.plain')}</p>}
      <table class="compare conv">
        <thead><tr><th>{t('conv.mesh')}</th><th>h</th><th>{t('result.maxStress')}</th><th>{t('result.sf')}</th><th>{t('result.disp')}</th></tr></thead>
        <tbody>
          {band.levels.map((l) => (
            <tr class={l.main ? 'current' : ''}>
              <td>{fmt(l.voxels / 1000, l.voxels < 10_000 ? 1 : 0)}k</td><td>{fmt(l.h, 2)}</td>
              <td>{fmt(l.ev.maxStress, 2)}</td><td>{fmtSf(l.ev.safetyFactor)}</td><td>{fmt(l.ev.maxDisplacement, 3)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {u && (
        <p class={u.kind === 'diverging' ? 'warn' : 'muted'}>
          {u.kind === 'converged' && t('conv.converged', { pct: pct(u) })}
          {u.kind === 'oscillating' && t('conv.oscillating', { pct: pct(u) })}
          {u.kind === 'converging' && t('conv.converging', { p: fmt(u.order!, 1), sf: fmtSf(1 / u.extrapolated!) })}
          {u.kind === 'diverging' && t('conv.diverging', { p: fmt(u.order!, 1) })}
          {band.disp && band.disp.kind !== 'converged' && ` ${t('conv.disp', { pct: pct(band.disp) })}`}
        </p>
      )}
    </>
  );
}

function ProbeTab(props: {
  result: PublicResult; view: ViewState; onView: (v: ViewState) => void; probes: Probe[]; onProbes: (p: Probe[]) => void;
  fieldContext: FieldContext; displayCase: number; material: Material; printVec: Vec3 | null; onCsv: () => void;
}) {
  const d = props.result.data;
  const f = probeFactors(props);
  return (
    <section>
      <div class="row">
        <button class={`with-ic ${props.view.probeMode ? 'active-tool' : ''}`} onClick={() => props.onView({ ...props.view, probeMode: !props.view.probeMode })}>
          <Icon name="probe" size={16} />{props.view.probeMode ? t('probe.stop') : t('probe.add')}
        </button>
        <Info text={t('probe.help')} />
      </div>
      {props.probes.length === 0 ? (
        <p class="muted">{t('probe.none')}</p>
      ) : (
        <>
          <table class="compare probes">
            <thead><tr><th>#</th><th>{t('probe.vm')}</th><th>σ₁ / σ₃</th><th>|u|</th><th>{t('compare.sf')}</th><th /></tr></thead>
            <tbody>
              {props.probes.map((p, i) => {
                const v = probeValues(d, props.displayCase, p, f, props.fieldContext);
                return (
                  <tr title={`x ${fmt(p.pos[0], 1)}  y ${fmt(p.pos[1], 1)}  z ${fmt(p.pos[2], 1)} mm`}>
                    <td>{i + 1}</td>
                    <td>{fmt(v.vm, 2)}</td>
                    <td>{fmt(v.s1, 1)} / {fmt(v.s3, 1)}</td>
                    <td>{fmt(v.disp, 3)}</td>
                    <td>{fmtSf(v.sf)}</td>
                    <td><button class="icon" title={t('bc.remove')} onClick={() => props.onProbes(props.probes.filter((q) => q !== p))}><Icon name="close" size={14} /></button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <small class="muted">{t('probe.units')}</small>
          <div class="row">
            <button class="small with-ic" onClick={props.onCsv}><Icon name="download" size={14} />CSV</button>
            <button class="small" onClick={() => props.onProbes([])}>{t('probe.clear')}</button>
          </div>
        </>
      )}
    </section>
  );
}

function probeFactors(p: { result: PublicResult; view: ViewState; displayCase: number; material: Material }) {
  return factors(p.result.data, { material: p.material, caseIndex: p.displayCase, factor: p.view.factor });
}

function ReactionTab(props: {
  result: PublicResult; view: ViewState; displayCase: number; material: Material; limits: Limits; supportNames: string[];
}) {
  const R = reactionsFor(props.result.data, { material: props.material, limits: props.limits, caseIndex: props.displayCase, factor: props.view.factor });
  const sum = [0, 1, 2].map((k) => R.reduce((a, r) => a + r[k], 0));
  const f1 = (v: number) => fmt(Math.abs(v) < 5e-4 ? 0 : v, Math.abs(v) < 100 ? 2 : 0);
  return (
    <section>
      <table class="compare reactions">
        <thead><tr><th>{t('reaction.support')}</th><th>Fx</th><th>Fy</th><th>Fz</th><th>|F|</th></tr></thead>
        <tbody>
          {R.map((r, i) => (
            <tr><td>{props.supportNames[i] ?? `${i + 1}`}</td><td>{f1(r[0])}</td><td>{f1(r[1])}</td><td>{f1(r[2])}</td><td><b>{f1(Math.hypot(...r))}</b></td></tr>
          ))}
          <tr class="sum"><td>{t('reaction.sum')}</td><td>{f1(sum[0])}</td><td>{f1(sum[1])}</td><td>{f1(sum[2])}</td><td><b>{f1(Math.hypot(...sum))}</b></td></tr>
        </tbody>
      </table>
      <small class="muted">{t('reaction.help')}</small>
    </section>
  );
}

/** Toolbar over the 3D view: field, deformed shape, section plane, probes, legend. */
export function ViewBar(props: {
  view: ViewState;
  /** several materials: the allowable stress differs per body (review D2.4) */
  multiMaterial?: boolean;
  onView: (v: ViewState) => void;
  ev: Evaluation;
  limits: Limits;
  advanced: boolean;
  layerActive: boolean;
  range: [number, number];
  axisRange: (axis: Axis) => [number, number];
  /** allowable stress in MPa, marked on the stress scale */
  allowable: number;
  /** exaggeration of the drawn deformation (0 = off) and the real largest displacement in mm */
  deformFactor: number;
  maxDisp: number;
  /** some surface regions are not evaluated (drawn grey) */
  hasExcluded: boolean;
  /** a plastic load step is shown: the plastic strain can be selected */
  peeqActive?: boolean;
}) {
  const { view, advanced } = props;
  const set = (p: Partial<ViewState>) => props.onView({ ...view, ...p });
  const axes: Axis[] = [0, 1, 2];
  const sec = view.section;
  const [lo, hi] = sec ? props.axisRange(sec.axis) : [0, 1];
  const fields = (advanced ? ADVANCED_FIELDS : BASIC_FIELDS).filter((f) => (f !== 'layer' || props.layerActive) && (f !== 'peeq' || props.peeqActive));
  const [min, max] = view.scale ? [view.scale.min, view.scale.max] : props.range;
  const unit = UNIT[view.field];
  const dec = (v: number) => (view.field === 'util' || Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 1 ? 1 : v === 0 ? 0 : 3);
  return (
    <>
      <div class="viewbar">
        {advanced ? (
          <label class="seg field-select">
            <span class="seg-label">{t('view.mode')}</span>
            <select value={view.field} onChange={(e) => set({ field: (e.target as HTMLSelectElement).value as Field, scale: null })}>
              {fields.map((f) => <option value={f}>{t(`field.${f}` as Key)}</option>)}
            </select>
          </label>
        ) : (
          <div class="seg" role="group" aria-label={t('view.mode')}>
            {fields.map((m) => (
              <button class={view.field === m ? 'on' : ''} onClick={() => set({ field: m, scale: null })}>{t(`view.${m === 'vm' ? 'stress' : m}` as Key)}</button>
            ))}
          </div>
        )}
        <label class="check">
          <input type="checkbox" checked={view.showBC} onChange={(e) => set({ showBC: (e.target as HTMLInputElement).checked })} />
          {t('result.showBC')}
        </label>
        <label class={`check ${sec ? 'disabled' : ''}`} title={sec ? t('result.deformedSection') : undefined}>
          <input type="checkbox" checked={view.deformed && !sec} disabled={!!sec} onChange={(e) => set({ deformed: (e.target as HTMLInputElement).checked })} />
          {t('result.showDeformed')}
          {sec && <span class="muted small"> ({t('result.deformedSection')})</span>}
        </label>
        {advanced && view.deformed && !sec && (
          <span class="seg deform-info">
            <span class="seg-label">{props.deformFactor > 1 ? t('view.exaggerated', { f: fmt(props.deformFactor, 0) }) : t('view.trueScale')}
              {' · '}{t('view.maxDisp', { v: fmt(props.maxDisp, props.maxDisp >= 1 ? 2 : 3) })}</span>
            {<button class={view.trueScale ? 'on' : ''} aria-pressed={view.trueScale} onClick={() => set({ trueScale: !view.trueScale })}>1:1</button>}
          </span>
        )}
        <div class="seg" role="group" aria-label={t('view.section')}>
          <span class="seg-label">{t('view.section')}</span>
          <button class={!sec ? 'on' : ''} onClick={() => set({ section: null })}>{t('view.off')}</button>
          {axes.map((a) => (
            <button class={sec?.axis === a ? 'on' : ''}
              onClick={() => {
                const [l, h] = props.axisRange(a);
                set({ section: { axis: a, at: (l + h) / 2 } });
              }}>
              {'XYZ'[a]}
            </button>
          ))}
          <Info text={help('view.sectionHelp', !advanced)} />
        </div>
        {sec && (
          <div class="seg section-ctl" title={t('view.sectionDrag')}>
            <input class="section-slider" type="range" min={lo} max={hi} step={(hi - lo) / 400} value={sec.at}
              aria-label={t('view.sectionPos')}
              onInput={(e) => set({ section: { ...sec, at: +(e.target as HTMLInputElement).value } })} />
            <input class="section-at" type="number" step={+((hi - lo) / 50).toPrecision(1)} value={+sec.at.toFixed(2)} aria-label={t('view.sectionPos')}
              onChange={(e) => set({ section: { ...sec, at: Math.min(hi, Math.max(lo, +(e.target as HTMLInputElement).value)) } })} />
            <span class="seg-label">mm</span>
            <button class="with-ic" title={t('view.sectionFlip')} aria-label={t('view.sectionFlip')}
              onClick={() => set({ section: { ...sec, flip: !sec.flip } })}><Icon name="flip" size={15} /></button>
          </div>
        )}
        {advanced && (
          <button class={`seg probe-btn with-ic ${view.probeMode ? 'on' : ''}`} onClick={() => set({ probeMode: !view.probeMode })}>
            <Icon name="probe" size={16} />{t('probe.tool')}
          </button>
        )}
      </div>
      <div class="legend-box">
        {(
          <>
            <div class="legend">
              {view.field === 'tc' && <b class="lg-word comp">{t('legend.compression')}</b>}
              <span>{fmt(min, dec(min))}</span>
              <div class={`ramp ${SIGNED[view.field] ? 'diverging' : ''}`} style={view.field === 'util' ? { background: rampCss(UTIL_STOPS) } : undefined}>
                {view.field === 'vm' && !props.multiMaterial && max > min && props.allowable > min && props.allowable <= max && (
                  <span class="ramp-mark" style={{ left: `${(100 * (props.allowable - min)) / (max - min)}%` }}
                    title={t('legend.allowable', { v: fmt(props.allowable, 1) })} />
                )}
              </div>
              <span>{fmt(max, dec(max))} {unit}</span>
              {view.field === 'tc' && <b class="lg-word tens">{t('legend.tension')}</b>}
              <Info text={help(view.field === 'vm' ? 'legend.stressHelp' : view.field === 'disp' ? 'legend.dispHelp' : view.field === 'util' ? 'legend.utilHelp' : `field.${view.field}Help` as Key, !advanced)} align="right" up />
            </div>
            {view.field === 'vm' && (
              <div class="lg-allow">{props.multiMaterial ? t('legend.allowablePerMaterial')
                : t(props.allowable > max ? 'legend.allowableAbove' : 'legend.allowable', { v: fmt(props.allowable, 1) })}</div>
            )}
            <div class="legend-opt"><WeakPin />{t('result.weak')}</div>
            {props.hasExcluded && !['disp', 'ux', 'uy', 'uz'].includes(view.field) && (
              <div class="legend-opt"><span class="chip excluded" />{t('legend.excluded')}<Info text={help('legend.excludedHelp', !advanced)} align="right" up /></div>
            )}
            {advanced && (
              <div class="legend-opt">
                <label><input type="checkbox" checked={view.scale === null} onChange={(e) => set({ scale: (e.target as HTMLInputElement).checked ? null : { min, max } })} /> {t('legend.auto')}</label>
                {view.scale && (
                  <>
                    <input type="number" aria-label="min" value={+view.scale.min.toPrecision(4)} onChange={(e) => set({ scale: { ...view.scale!, min: +(e.target as HTMLInputElement).value } })} />
                    <span>…</span>
                    <input type="number" aria-label="max" value={+view.scale.max.toPrecision(4)} onChange={(e) => set({ scale: { ...view.scale!, max: +(e.target as HTMLInputElement).value } })} />
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** the weak-point pin of the 3D view, as a small legend symbol */
function WeakPin() {
  return (
    <svg class="weak-pin" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path d="M12 22.5 5.6 13.4A7.6 7.6 0 1 1 18.4 13.4Z" fill="#d6293e" stroke="#fff" stroke-width="1.4" stroke-linejoin="round" />
      <path d="M7.8 10.6 10.4 7.8 12.4 9.8 15.8 6.4" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

/** a collapsible block of the result panel: a header line with title and short summary, the content below */
function Fold(p: { title: string; summary?: preact.ComponentChildren; info?: string; cls?: string; open?: boolean; children: preact.ComponentChildren }) {
  const [open, setOpen] = useState(!!p.open);
  return (
    <section class={`fold ${open ? 'open' : ''} ${p.cls ?? ''}`}>
      <div class="fold-head">
        <button class="fold-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevron" size={14} />
          <span class="fold-title">{p.title}</span>
          {p.summary !== undefined && p.summary !== null && <span class="fold-sum">{p.summary}</span>}
        </button>
        {p.info && <Info text={p.info} align="right" />}
      </div>
      {open && <div class="fold-body">{p.children}</div>}
    </section>
  );
}
