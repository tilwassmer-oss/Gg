import type { TopologyResult } from '../core/analysis';
import { fmt, t } from '../i18n';
import { Icon } from './icons';
import { Info } from './Info';

/** Result of a topology optimisation (generative design): figures, history, strength check, STL download. */
export function DesignPanel(props: {
  design: TopologyResult;
  /** mode A: share of material asked for */
  target: number;
  mode: 'stiff' | 'light';
  /** mode B: safety factor asked for */
  sfTarget: number;
  /** automatic strength check of the shape (null while not started) */
  check?: { state: 'running' | 'done' | 'error'; sf?: number };
  /** mode B: run again with a stricter target (null: not possible now) */
  onRetarget: (() => void) | null;
  showPart: boolean;
  onShowPart: (on: boolean) => void;
  onStl: () => void;
  on3mf: () => void;
  onBack: () => void;
  /** stage 2: compute the shape (null: the model changed since the optimisation) */
  onVerify: (() => void) | null;
}) {
  const d = props.design;
  const stiff = d.compliance > 0 ? d.compliance0 / d.compliance : 0;
  const kept = d.volumeSolid;
  // the share refers to the design space (larger than the part if it was extended)
  const massKept = (d.domainMassG ?? d.massG) * kept;
  // stiffness per material compared to the full part: > 1 means the material is used better
  const perMat = kept > 0 ? stiff / kept : 0;
  const light = props.mode === 'light';
  const ck = props.check;
  const sfReal = ck?.state === 'done' ? ck.sf ?? 0 : null;
  // the check is the real safety factor; it falls short when the optimisation grid misses thin members or edges
  const short = light && sfReal !== null && sfReal < props.sfTarget * 0.98;
  const sfNew = sfReal ? (props.sfTarget * props.sfTarget) / sfReal : 0;
  return (
    <div class="result-panel design-panel">
      <div class="result-head">
        <button class="back with-ic" onClick={props.onBack}><Icon name="back" size={16} />{t('result.back')}</button>
      </div>
      <section>
        <h2>{t('design.resultTitle')} <span class="beta">Beta</span></h2>
        <p>{light
          ? t('design.summaryLight', { p: fmt(kept * 100, 0), sf: fmt(props.sfTarget, 1) })
          : t('design.summary', { p: fmt(kept * 100, 0), s: fmt(stiff * 100, 0) })}</p>
        <table class="values">
          <tbody>
            <tr><td>{t('design.kept')}</td><td>{fmt(kept * 100, 0)} %{!light && <span class="muted small"> ({t('design.target', { p: fmt(props.target * 100, 0) })})</span>}</td></tr>
            <tr class="design-check" data-check={ck?.state ?? 'none'}>
              <td>{t('design.check')} <Info text={t('design.checkHelp')} /></td>
              <td>{!ck || ck.state === 'running' ? <span class="muted">{t('design.checkRunning')}</span>
                : ck.state === 'error' ? <span class="muted">{t('design.checkFailed')}</span>
                : <b class={short ? 'bad' : ''} data-check-sf={fmt(sfReal ?? 0, 2)}>{fmt(sfReal ?? 0, 2)}</b>}
                {light && <span class="muted small"> ({t('design.sfGoal', { sf: fmt(props.sfTarget, 1) })})</span>}</td>
            </tr>
            {light && d.sfModel !== undefined && (
              <tr><td>{t('design.sfModel')} <Info text={t('design.sfModelHelp')} /></td><td>{fmt(d.sfModel, 2)}</td></tr>
            )}
            <tr><td>{t('design.mass')}</td><td>{fmt(d.massG, d.massG < 10 ? 1 : 0)} g → {fmt(massKept, massKept < 10 ? 1 : 0)} g</td></tr>
            <tr><td>{t('design.stiffness')} <Info text={t('design.stiffnessHelp')} /></td><td>{fmt(stiff * 100, 0)} %</td></tr>
            <tr><td>{t('design.efficiency')} <Info text={t('design.efficiencyHelp')} /></td><td>{fmt(perMat, 2)} ×</td></tr>
            <tr><td>{t('design.iterations')}</td><td>{d.iterations} {d.converged ? t('design.converged') : t('design.notConverged')}</td></tr>
            <tr><td>{t('design.grid')}</td><td>{d.voxels.toLocaleString()} · {fmt(d.voxelSize, 2)} mm · {fmt(d.seconds, 0)} s</td></tr>
          </tbody>
        </table>
        {short && (
          <div class="warn design-short" data-design-short>
            <p class="small">{t('design.short', { sf: fmt(sfReal!, 2), t: fmt(props.sfTarget, 1) })}</p>
            <button class="small" disabled={!props.onRetarget} data-retarget onClick={() => props.onRetarget?.()}>
              {t('design.retarget', { sf: fmt(sfNew, 2) })}
            </button>
          </div>
        )}
        {(d.hints ?? []).map((h) => <p key={h} class="warn small">{t(`gd.hint.${h}`)}</p>)}
        {light ? <SfHistory history={d.history} target={props.sfTarget} /> : <History history={d.history} c0={d.compliance0} />}
        <label class="check">
          <input type="checkbox" checked={props.showPart} onChange={(e) => props.onShowPart((e.target as HTMLInputElement).checked)} />
          {t('design.showPart')}
        </label>
        <button class="primary with-ic" disabled={!props.onVerify} onClick={() => props.onVerify?.()}><Icon name="run" size={16} />{t('design.verify')}</button>
        <p class="muted small">{t('design.verifyHelp')}</p>
        <div class="row design-dl">
          <button class="with-ic design-stl" onClick={props.onStl}><Icon name="download" size={16} />{t('design.stl')}</button>
          <button class="with-ic design-3mf" data-3mf onClick={props.on3mf}><Icon name="download" size={16} />{t('design.3mf')}</button>
        </div>
        {d.geometry && d.geometry !== 'exact' && <p class="muted small" data-geometry={d.geometry}>{t(`design.geometry.${d.geometry}`)}</p>}
      </section>
      <section>
        <h3>{t('design.limitsTitle')}</h3>
        <ul class="small design-notes">
          <li>{t(light ? 'design.limit1Light' : 'design.limit1')}</li>
          <li>{t('design.limit2')}</li>
          <li>{t('design.limit3')}</li>
        </ul>
      </section>
    </div>
  );
}

/** relative stiffness (C0 / C) over the iterations */
function History({ history, c0 }: { history: TopologyResult['history']; c0: number }) {
  if (history.length < 2) return null;
  const W = 300, H = 90, P = 6;
  const vals = history.map((h) => (h.c > 0 ? c0 / h.c : 0));
  const hi = Math.max(...vals, 1e-9);
  const x = (i: number) => P + (i / (vals.length - 1)) * (W - 2 * P);
  const y = (v: number) => H - P - (v / hi) * (H - 2 * P);
  const d = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  return (
    <figure class="design-hist">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('design.history')}>
        <line x1={P} x2={W - P} y1={H - P} y2={H - P} class="axis" />
        <path d={d} class="line" />
      </svg>
      <figcaption class="muted small">{t('design.history')}</figcaption>
    </figure>
  );
}

/** mode B: safety factor of the optimisation model over the iterations, with the target */
function SfHistory({ history, target }: { history: TopologyResult['history']; target: number }) {
  if (history.length < 2) return null;
  const W = 300, H = 90, P = 6;
  const vals = history.map((h) => Math.min(h.sf ?? 0, 3 * target));
  const hi = Math.max(...vals, 1.5 * target);
  const x = (i: number) => P + (i / (vals.length - 1)) * (W - 2 * P);
  const y = (v: number) => H - P - (v / hi) * (H - 2 * P);
  const d = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const vol = history.map((h, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${(H - P - h.v * (H - 2 * P)).toFixed(1)}`).join('');
  return (
    <figure class="design-hist">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('design.historyLight')}>
        <line x1={P} x2={W - P} y1={H - P} y2={H - P} class="axis" />
        <line x1={P} x2={W - P} y1={y(target)} y2={y(target)} class="target" />
        <path d={vol} class="line vol" />
        <path d={d} class="line" />
      </svg>
      <figcaption class="muted small">{t('design.historyLight')}</figcaption>
    </figure>
  );
}
