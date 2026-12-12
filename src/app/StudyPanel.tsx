/**
 * Gallery of a variant study (generative design v2, phase 5): a scatter of mass against the checked safety factor
 * with the Pareto front, and one card per variant. A click opens the variant like a single optimisation.
 */
import { useState } from 'preact/hooks';
import { paretoFront, STUDY_MAX, STUDY_SFS, STUDY_VOLUMES, studyCount, type StudyParams, type VariantParams } from '../core/gd/study';
import { fmt, t } from '../i18n';
import { Icon } from './icons';
import { Info } from './Info';

export interface StudyCard {
  params: VariantParams;
  materialName: string;
  state: 'queued' | 'running' | 'done' | 'failed';
  thumb?: string;
  massG?: number;
  /** stiffness relative to the full part */
  stiff?: number;
  /** safety factor of the automatic check (null: check not possible) */
  sf?: number | null;
  iterations?: number;
  seconds?: number;
}

type SortKey = 'mass' | 'sf' | 'stiff';

export function StudyPanel(p: {
  cards: StudyCard[];
  selected: number;
  onSelect: (i: number) => void;
  onOpen: (i: number) => void;
  onBack: () => void;
  /** run the variants still queued (after a cancel) */
  onResume: (() => void) | null;
}) {
  const [sort, setSort] = useState<SortKey>('mass');
  const done = p.cards.map((c, i) => ({ c, i })).filter((x) => x.c.state === 'done');
  const front = paretoFront(p.cards.map((c) => ({ mass: c.state === 'done' ? c.massG ?? Infinity : Infinity, sf: c.state === 'done' ? c.sf ?? null : null })));
  const order = [...p.cards.map((c, i) => ({ c, i }))].sort((a, b) => {
    const val = (x: StudyCard) => (sort === 'mass' ? x.massG ?? Infinity : sort === 'sf' ? -(x.sf ?? -Infinity) : -(x.stiff ?? -Infinity));
    return val(a.c) - val(b.c);
  });
  const queued = p.cards.filter((c) => c.state === 'queued').length;
  const paramText = (c: StudyCard) => [
    c.params.mode === 'stiff' ? t('study.pVolume', { p: fmt(c.params.value * 100, 0) }) : t('study.pSf', { sf: fmt(c.params.value, 1) }),
    c.params.rMin === null ? t('study.pRminAuto') : t('study.pRmin', { r: fmt(c.params.rMin, 1) }),
    c.materialName,
  ].join(' · ');
  return (
    <div class="result-panel study-panel">
      <div class="result-head">
        <button class="back with-ic" onClick={p.onBack}><Icon name="back" size={16} />{t('result.back')}</button>
      </div>
      <section>
        <h2>{t('study.title')} <span class="beta">Beta</span> <Info text={t('study.help')} /></h2>
        <p class="small">{t('study.summary', { n: done.length, m: p.cards.length, f: front.filter(Boolean).length })}</p>
        {queued > 0 && p.onResume && (
          <p class="small">{t('study.queued', { n: queued })} <button class="link" data-study-resume onClick={p.onResume}>{t('study.resume')}</button></p>
        )}
        <Scatter cards={p.cards} front={front} selected={p.selected} onSelect={p.onSelect} />
        <div class="study-sort">
          <span class="muted small">{t('study.sort')}</span>
          <div class="seg" role="group" aria-label={t('study.sort')}>
            {(['mass', 'sf', 'stiff'] as SortKey[]).map((k) => (
              <button key={k} class={sort === k ? 'on' : ''} aria-pressed={sort === k} onClick={() => setSort(k)}>{t(`study.sort.${k}`)}</button>
            ))}
          </div>
        </div>
        <ul class="study-cards">
          {order.map(({ c, i }) => (
            <li key={i} class={`study-card ${i === p.selected ? 'sel' : ''} ${front[i] ? 'pareto' : ''} ${c.state}`} data-study-card={i}
              onMouseEnter={() => c.state === 'done' && p.onSelect(i)}>
              <button class="study-card-btn" disabled={c.state !== 'done'} onClick={() => p.onOpen(i)}>
                {c.thumb ? <img src={c.thumb} alt="" width={96} height={96} /> : <span class="study-thumb-empty">{t(`study.state.${c.state}`)}</span>}
                <span class="study-card-body">
                  <span class="study-card-params small">{paramText(c)}</span>
                  {c.state === 'done' ? (
                    <span class="study-card-figs">
                      <span><b>{fmt(c.massG ?? 0, (c.massG ?? 0) < 10 ? 1 : 0)} g</b><small>{t('study.mass')}</small></span>
                      <span><b class={c.sf != null && c.params.mode === 'light' && c.sf < c.params.value * 0.98 ? 'bad' : ''}>{c.sf != null ? fmt(c.sf, 2) : '–'}</b><small>{t('study.sf')}</small></span>
                      <span><b>{fmt((c.stiff ?? 0) * 100, 0)} %</b><small>{t('study.stiff')}</small></span>
                    </span>
                  ) : <span class="muted small">{t(`study.state.${c.state}`)}</span>}
                  {front[i] && <span class="study-badge">{t('study.pareto')}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <p class="muted small">{t('study.openHint')}</p>
      </section>
    </div>
  );
}

/** mass (x) against checked safety factor (y); the Pareto front joined by a line */
function Scatter(p: { cards: StudyCard[]; front: boolean[]; selected: number; onSelect: (i: number) => void }) {
  const pts = p.cards.map((c, i) => ({ c, i })).filter((x) => x.c.state === 'done' && x.c.sf != null && x.c.massG != null);
  if (pts.length < 1) return null;
  const W = 300, H = 170, L = 34, B = 24, T = 8, R = 8;
  const ms = pts.map((x) => x.c.massG!), ss = pts.map((x) => x.c.sf!);
  const m0 = Math.min(...ms), m1 = Math.max(...ms), s0 = Math.min(...ss, 0), s1 = Math.max(...ss) * 1.1 || 1;
  const pad = (m1 - m0) * 0.08 || m0 * 0.1 || 1;
  const x = (m: number) => L + ((m - (m0 - pad)) / (m1 - m0 + 2 * pad)) * (W - L - R);
  const y = (s: number) => H - B - ((s - s0) / (s1 - s0)) * (H - B - T);
  const fr = pts.filter((q) => p.front[q.i]).sort((a, b) => a.c.massG! - b.c.massG!);
  return (
    <figure class="study-scatter">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('study.scatter')}>
        <line x1={L} x2={W - R} y1={H - B} y2={H - B} class="axis" />
        <line x1={L} x2={L} y1={T} y2={H - B} class="axis" />
        <text x={(L + W - R) / 2} y={H - 6} class="lbl" text-anchor="middle">{t('study.axisMass')}</text>
        <text x={10} y={(T + H - B) / 2} class="lbl" text-anchor="middle" transform={`rotate(-90 10 ${(T + H - B) / 2})`}>{t('study.axisSf')}</text>
        <text x={L - 4} y={y(s1) + 4} class="tick" text-anchor="end">{fmt(s1, 1)}</text>
        <text x={L - 4} y={y(s0)} class="tick" text-anchor="end">{fmt(s0, 1)}</text>
        <text x={x(m0)} y={H - B + 12} class="tick" text-anchor="middle">{fmt(m0, m0 < 10 ? 1 : 0)}</text>
        {m1 > m0 && <text x={x(m1)} y={H - B + 12} class="tick" text-anchor="middle">{fmt(m1, m1 < 10 ? 1 : 0)} g</text>}
        {fr.length > 1 && <path class="front" d={fr.map((q, k) => `${k ? 'L' : 'M'}${x(q.c.massG!).toFixed(1)},${y(q.c.sf!).toFixed(1)}`).join('')} />}
        {pts.map((q) => (
          <circle key={q.i} cx={x(q.c.massG!)} cy={y(q.c.sf!)} r={q.i === p.selected ? 6 : 4.5}
            class={`pt ${p.front[q.i] ? 'pareto' : ''} ${q.i === p.selected ? 'sel' : ''}`} data-study-pt={q.i}
            onClick={() => p.onSelect(q.i)} />
        ))}
      </svg>
      <figcaption class="muted small">{t('study.scatterCap')}</figcaption>
    </figure>
  );
}

/** the study's parameter lists in the design section */
export function StudySetup(p: {
  params: StudyParams;
  onChange: (s: StudyParams) => void;
  materials: { id: string; name: string }[];
  disabled: boolean;
}) {
  const s = p.params;
  const list = s.mode === 'stiff' ? STUDY_VOLUMES : STUDY_SFS;
  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const n = studyCount(s);
  const second = s.rMins.find((r) => r !== null) ?? null;
  return (
    <div class="gd-group study-setup">
      <span class="gd-label">{s.mode === 'stiff' ? t('study.values.stiff') : t('study.values.light')}</span>
      <div class="study-chips">
        {list.map((v) => (
          <label key={v} class={`study-chip ${s.values.includes(v) ? 'on' : ''}`}>
            <input type="checkbox" checked={s.values.includes(v)} disabled={p.disabled} data-study-value={v}
              onChange={() => p.onChange({ ...s, values: toggle(s.values, v) })} />
            {s.mode === 'stiff' ? `${fmt(v * 100, 0)} %` : fmt(v, 1)}
          </label>
        ))}
      </div>
      <span class="gd-label">{t('study.rMins')} <Info text={t('study.rMinsHelp')} /></span>
      <label class="gd-inline">{t('study.rMinSecond')}
        <input type="number" min={0.2} step={0.1} value={second ?? ''} placeholder={t('study.none')} disabled={p.disabled}
          onChange={(e) => {
            const v = parseFloat((e.target as HTMLInputElement).value.replace(',', '.'));
            p.onChange({ ...s, rMins: Number.isFinite(v) && v > 0 ? [null, v] : [null] });
          }} /> mm
      </label>
      <span class="gd-label">{t('study.materials')}</span>
      <div class="study-mats">
        {p.materials.map((m) => (
          <label key={m.id} class="check small">
            <input type="checkbox" checked={s.materials.includes(m.id)} disabled={p.disabled || (s.materials.length === 1 && s.materials[0] === m.id)}
              onChange={() => p.onChange({ ...s, materials: toggle(s.materials, m.id) })} />
            {m.name}
          </label>
        ))}
      </div>
      <small class={n > STUDY_MAX ? 'warn' : 'muted'} data-study-count={Math.min(n, STUDY_MAX)}>
        {n > STUDY_MAX ? t('study.countCapped', { n, m: STUDY_MAX }) : t('study.count', { n })}
      </small>
    </div>
  );
}
