/** Result screen: rating, "what if" load slider, material comparison, view modes and section plane. */
import { useMemo } from 'preact/hooks';
import type { Limits } from '../core/evaluate';
import type { Material } from '../core/materials';
import { compareMaterials, type Evaluation } from '../core/whatif';
import { fmt, t, type Key } from '../i18n';
import type { PublicResult } from '../worker/analysis.worker';
import { Info } from './Info';
import type { Axis, ViewMode } from './resultView';

export interface ViewState {
  kg: number;
  mode: ViewMode;
  deformed: boolean;
  section: { axis: Axis; at: number } | null;
}

const fmtKg = (kg: number) => fmt(kg, kg < 10 ? 2 : 1);
const fmtSf = (sf: number) => (Number.isFinite(sf) ? fmt(sf, 2) : '∞');

function sliderMax(res: PublicResult): number {
  const kg0 = res.data.base.totalKg;
  const holds = res.holdsKg;
  const m = Math.max(2 * kg0, holds !== null && Number.isFinite(holds) ? 2 * holds : 0);
  return m > 0 ? m : 1;
}

export function ResultPanel(props: {
  result: PublicResult;
  ev: Evaluation;
  view: ViewState;
  onView: (v: ViewState) => void;
  material: Material;
  materials: Material[];
  limits: Limits;
  onMaterial: (id: string) => void;
  onBack: () => void;
  onSave: () => void;
  onImage: () => void;
}) {
  const { result: res, ev, view } = props;
  const kg0 = res.data.base.totalKg;
  const rows = useMemo(
    () => compareMaterials(res.data, props.materials, view.kg, props.limits),
    [res, props.materials, view.kg, props.limits],
  );
  const max = sliderMax(res);
  const step = Math.max(max / 400, 0.001);
  const setKg = (kg: number) => props.onView({ ...view, kg: Math.max(0, kg) });

  return (
    <div class="result-panel">
      <div class="result-head">
        <button class="back" onClick={props.onBack}>← {t('result.back')}</button>
        <Info label={t('disclaimer.badge')} text={t('disclaimer')} class="badge-warn" align="right" />
      </div>

      <section class={`verdict ${ev.rating}`}>
        <div class="light">
          <span class={`lamp red ${ev.rating === 'red' ? 'on' : ''}`} />
          <span class={`lamp yellow ${ev.rating === 'yellow' ? 'on' : ''}`} />
          <span class={`lamp green ${ev.rating === 'green' ? 'on' : ''}`} />
          <div>
            <strong>{t(`result.${ev.rating}` as Key)}</strong>
            <div>
              {t('result.sf')}: <b class="sf">{fmtSf(ev.safetyFactor)}</b>{' '}
              <Info text={t('result.sfHelp', { green: fmt(props.limits.green, 1), yellow: fmt(props.limits.yellow, 1) })} />
            </div>
          </div>
        </div>
        {ev.failsUnderOwnWeight && <p class="error">{t('result.ownWeight')}</p>}
        {ev.holdsKg !== null && !ev.failsUnderOwnWeight && (
          <p class="holds">
            {Number.isFinite(ev.holdsKg) ? t('result.holds', { kg: fmtKg(ev.holdsKg) }) : t('result.holdsInf')}{' '}
            <Info text={t('result.holdsHelp')} />
          </p>
        )}
        {res.warnings.map((w) => <p class="warn">{t(`warn.${w}` as Key)}</p>)}
      </section>

      {kg0 > 0 && (
        <section class="whatif">
          <h3>
            {t('whatif.title')} <Info text={t('whatif.help')} />
          </h3>
          <div class="row">
            <input class="kg-slider" type="range" min={0} max={max} step={step} value={Math.min(view.kg, max)}
              aria-label={t('whatif.title')}
              onInput={(e) => setKg(+(e.target as HTMLInputElement).value)} />
          </div>
          <div class="row">
            <input class="kg-input" type="number" min={0} step={0.1} value={+view.kg.toFixed(3)}
              onChange={(e) => setKg(+(e.target as HTMLInputElement).value || 0)} />
            <span>{t('bc.kg')}</span>
            {Math.abs(view.kg - kg0) > 1e-9 && (
              <button class="small" onClick={() => setKg(kg0)}>↺ {t('whatif.reset', { kg: fmtKg(kg0) })}</button>
            )}
          </div>
        </section>
      )}

      <section>
        <table class="values">
          <tbody>
            <tr><td>{t('result.maxStress')}</td><td>{fmt(ev.maxStress, 2)} MPa</td></tr>
            <tr><td>{t('result.allowable')} <Info text={t('material.reductionHelp')} /></td><td>{fmt(ev.allowable, 1)} MPa</td></tr>
            <tr><td>{t('result.disp')}</td><td>{fmt(ev.maxDisplacement, 3)} mm</td></tr>
            <tr><td>{t('result.mass')}</td><td>{fmt(ev.massG, 1)} g</td></tr>
          </tbody>
        </table>
        <p class="hint"><span class="dot" /> {t('result.weak')} <Info text={t('result.weakHelp')} /></p>
      </section>

      <section>
        <h3>
          {t('compare.title')} <Info text={t('compare.help')} />
        </h3>
        <table class="compare">
          <thead>
            <tr><th>{t('material.name')}</th><th>{t('compare.sf')}</th><th>{t('compare.holds')}</th><th>{t('compare.disp')}</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr class={`${r.material.id === props.material.id ? 'current' : ''}`}
                title={t('compare.pick')} onClick={() => props.onMaterial(r.material.id)}>
                <td><span class={`chip ${r.rating}`} />{r.material.name}</td>
                <td>{fmtSf(r.safetyFactor)}</td>
                <td>{r.holdsKg === null ? '–' : r.failsUnderOwnWeight ? '0' : Number.isFinite(r.holdsKg) ? `${fmtKg(r.holdsKg)} kg` : '∞'}</td>
                <td>{fmt(r.maxDisplacement, 2)} mm</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section class="actions">
        <button class="primary" onClick={props.onSave}>💾 {t('project.save')}</button>
        <button onClick={props.onImage}>📷 {t('result.image')}</button>
        <small class="details">
          {t('result.details', { voxels: res.voxels.toLocaleString(), h: fmt(res.voxelSize, 2), time: fmt(res.seconds, 1) })}
        </small>
      </section>
    </div>
  );
}

/** Toolbar over the 3D view: view mode, deformed shape, section plane, legend. */
export function ViewBar(props: {
  view: ViewState;
  onView: (v: ViewState) => void;
  ev: Evaluation;
  limits: Limits;
  range: (axis: Axis) => [number, number];
}) {
  const { view, ev } = props;
  const set = (p: Partial<ViewState>) => props.onView({ ...view, ...p });
  const modes: ViewMode[] = ['stress', 'disp', 'safety'];
  const axes: Axis[] = [0, 1, 2];
  const sec = view.section;
  const [lo, hi] = sec ? props.range(sec.axis) : [0, 1];
  return (
    <>
      <div class="viewbar">
        <div class="seg" role="group" aria-label={t('view.mode')}>
          {modes.map((m) => (
            <button class={view.mode === m ? 'on' : ''} onClick={() => set({ mode: m })}>{t(`view.${m}` as Key)}</button>
          ))}
        </div>
        <label class="check">
          <input type="checkbox" checked={view.deformed} onChange={(e) => set({ deformed: (e.target as HTMLInputElement).checked })} />
          {t('result.showDeformed')}
        </label>
        <div class="seg" role="group" aria-label={t('view.section')}>
          <span class="seg-label">{t('view.section')}</span>
          <button class={!sec ? 'on' : ''} onClick={() => set({ section: null })}>{t('view.off')}</button>
          {axes.map((a) => (
            <button class={sec?.axis === a ? 'on' : ''}
              onClick={() => {
                const [l, h] = props.range(a);
                set({ section: { axis: a, at: (l + h) / 2 } });
              }}>
              {'XYZ'[a]}
            </button>
          ))}
          <Info text={t('view.sectionHelp')} />
        </div>
        {sec && (
          <input class="section-slider" type="range" min={lo} max={hi} step={(hi - lo) / 400} value={sec.at}
            aria-label={t('view.sectionPos')}
            onInput={(e) => set({ section: { ...sec, at: +(e.target as HTMLInputElement).value } })} />
        )}
      </div>
      <div class="legend-box">
        {view.mode === 'safety' ? (
          <div class="legend safety">
            <span><span class="chip green" />{t('legend.safe', { v: fmt(props.limits.green, 1) })}</span>
            <span><span class="chip yellow" />{t('legend.tight', { a: fmt(props.limits.yellow, 1), b: fmt(props.limits.green, 1) })}</span>
            <span><span class="chip red" />{t('legend.critical', { v: fmt(props.limits.yellow, 1) })}</span>
          </div>
        ) : (
          <div class="legend">
            <span>0</span>
            <div class="ramp" />
            <span>
              {view.mode === 'stress' ? `${fmt(ev.maxStress, 1)} MPa` : `${fmt(ev.maxDisplacement, 3)} mm`}
            </span>
            <Info text={t(view.mode === 'stress' ? 'legend.stressHelp' : 'legend.dispHelp')} align="right" />
          </div>
        )}
      </div>
    </>
  );
}
