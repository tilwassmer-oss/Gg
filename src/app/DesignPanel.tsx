import type { TopologyResult } from '../core/analysis';
import { fmt, t } from '../i18n';
import { Icon } from './icons';
import { Info } from './Info';

/** Result of a topology optimisation (generative design, stage 1): figures, history, STL download. */
export function DesignPanel(props: {
  design: TopologyResult;
  target: number;
  showPart: boolean;
  onShowPart: (on: boolean) => void;
  onStl: () => void;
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
  return (
    <div class="result-panel design-panel">
      <div class="result-head">
        <button class="back with-ic" onClick={props.onBack}><Icon name="back" size={16} />{t('result.back')}</button>
      </div>
      <section>
        <h2>{t('design.resultTitle')} <span class="beta">Beta</span></h2>
        <p>{t('design.summary', { p: fmt(kept * 100, 0), s: fmt(stiff * 100, 0) })}</p>
        <table class="values">
          <tbody>
            <tr><td>{t('design.kept')}</td><td>{fmt(kept * 100, 0)} % <span class="muted small">({t('design.target', { p: fmt(props.target * 100, 0) })})</span></td></tr>
            <tr><td>{t('design.mass')}</td><td>{fmt(d.massG, d.massG < 10 ? 1 : 0)} g → {fmt(massKept, massKept < 10 ? 1 : 0)} g</td></tr>
            <tr><td>{t('design.stiffness')} <Info text={t('design.stiffnessHelp')} /></td><td>{fmt(stiff * 100, 0)} %</td></tr>
            <tr><td>{t('design.efficiency')} <Info text={t('design.efficiencyHelp')} /></td><td>{fmt(perMat, 2)} ×</td></tr>
            <tr><td>{t('design.iterations')}</td><td>{d.iterations} {d.converged ? t('design.converged') : t('design.notConverged')}</td></tr>
            <tr><td>{t('design.grid')}</td><td>{d.voxels.toLocaleString()} · {fmt(d.voxelSize, 2)} mm · {fmt(d.seconds, 0)} s</td></tr>
          </tbody>
        </table>
        {(d.hints ?? []).map((h) => <p key={h} class="warn small">{t(`gd.hint.${h}`)}</p>)}
        <History history={d.history} c0={d.compliance0} />
        <label class="check">
          <input type="checkbox" checked={props.showPart} onChange={(e) => props.onShowPart((e.target as HTMLInputElement).checked)} />
          {t('design.showPart')}
        </label>
        <button class="primary with-ic" disabled={!props.onVerify} onClick={() => props.onVerify?.()}><Icon name="run" size={16} />{t('design.verify')}</button>
        <p class="muted small">{t('design.verifyHelp')}</p>
        <button class="with-ic design-stl" onClick={props.onStl}><Icon name="download" size={16} />{t('design.stl')}</button>
      </section>
      <section>
        <h3>{t('design.limitsTitle')}</h3>
        <ul class="small design-notes">
          <li>{t('design.limit1')}</li>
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
