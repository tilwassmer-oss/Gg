import { useEffect, useRef, useState } from 'preact/hooks';
import type { AnalysisInput, ProgressInfo } from '../core/analysis';
import { fmt, t, type Key } from '../i18n';
import { fmtForce, type ForceUnit } from './ResultScreen';

export type RunInfo = ProgressInfo & { threads?: number };
export interface RunState {
  stage: string;
  fraction: number;
  info?: RunInfo;
}

/** the steps shown in the list; solveLoad / solveWeight are one step */
type Step = 'voxelize' | 'setup' | 'solve' | 'post' | 'buckling' | 'nonlinear';
const stepOf = (stage: string): Step => (stage === 'solveLoad' || stage === 'solveWeight' ? 'solve' : (stage as Step));

const FACTS = 14;

/** rough operation count of one preconditioned CG iteration per element (K·x 24×24 plus a multigrid V-cycle ≈ 10 K·x) */
const OPS_PER_EL_IT = 2 * 24 * 24 * 10;

const clock = (s: number) => {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${String(m).padStart(2, '0')}:${r.toFixed(1).padStart(4, '0')}`;
};
const big = (n: number) => fmt(Math.round(n), 0);
const sci = (x: number) => {
  if (!(x > 0)) return '0';
  const e = Math.floor(Math.log10(x));
  return `${fmt(x / 10 ** e, 2)}·10${String(e).replace('-', '⁻').replace(/\d/g, (d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[+d])}`;
};
/** a duration in seconds, in the largest fitting unit */
function humanTime(s: number): string {
  const units: [number, Key][] = [[31557600, 'wait.years'], [86400, 'wait.days'], [3600, 'wait.hours'], [60, 'wait.minutes']];
  for (const [d, k] of units) if (s >= d) return t(k, { n: fmt(s / d, s / d < 10 ? 1 : 0) });
  return t('wait.seconds', { n: fmt(s, 0) });
}

/**
 * Large centred window while an analysis runs: steps, live figures of the solver (model size, CG convergence,
 * load stepping), a small log and rotating facts, so the wait is visibly busy (and a bit entertaining).
 */
export function RunningModal(props: { run: RunState; input: AnalysisInput | null; unit: ForceUnit; onCancel: () => void }) {
  const { run, input } = props;
  const info = run.info ?? {};
  const step = stepOf(run.stage);
  const steps: Step[] = ['voxelize', 'setup', 'solve', 'post',
    ...(input?.buckling ? ['buckling' as Step] : []),
    ...(input?.nonlinear && (input.nonlinear.plastic || input.nonlinear.geometric) ? ['nonlinear' as Step] : [])];

  const [now, setNow] = useState(() => performance.now());
  const t0 = useRef(performance.now());
  // per step: when it started and (once left) how long it took; the furthest step reached
  const times = useRef(new Map<Step, { start: number; end?: number }>());
  const furthest = useRef(0);
  const residuals = useRef<number[]>([]);
  const nlCurve = useRef<{ f: number; u: number; d: number }[]>([]);
  const cgTotal = useRef(0);
  const lastCg = useRef(0);
  const log = useRef<{ at: number; text: string }[]>([]);
  const seen = useRef<{ stage?: string; dofs?: number; voxels?: number; nlStep?: number; bkCase?: number; minRes?: number }>({});
  const [fact, setFact] = useState(() => Math.floor(Math.random() * FACTS));

  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), 100);
    const fid = setInterval(() => setFact((f) => (f + 1) % FACTS), 9000);
    return () => { clearInterval(id); clearInterval(fid); };
  }, []);

  // collect the history from the progress messages (render-time bookkeeping on refs: each message renders once)
  const s = seen.current;
  const at = performance.now() - t0.current;
  const say = (text: string) => {
    log.current.push({ at, text });
    if (log.current.length > 40) log.current.shift();
  };
  if (s.stage !== run.stage) {
    const prevStep = s.stage ? stepOf(s.stage) : null;
    if (prevStep && prevStep !== step) {
      const tm = times.current.get(prevStep);
      if (tm && tm.end === undefined) tm.end = at;
      if (prevStep === 'solve' && lastCg.current > 0) say(t('wait.log.cgDone', { n: lastCg.current, r: sci(s.minRes ?? 0) }));
    }
    if (!times.current.has(step) || prevStep !== step) times.current.set(step, { start: at });
    const idx = steps.indexOf(step);
    if (idx > furthest.current) furthest.current = idx;
    if (prevStep !== step) say(t(`stage.${run.stage}` as Key));
    if (step === 'solve') { residuals.current = []; s.minRes = undefined; lastCg.current = 0; }
    s.stage = run.stage;
  }
  if (info.voxels !== undefined && info.voxels !== s.voxels) {
    s.voxels = info.voxels;
    say(t('wait.log.voxels', { n: big(info.voxels), h: fmt(info.voxelSize ?? 0, 2) }));
  }
  if (info.dofs !== undefined && info.dofs !== s.dofs) {
    s.dofs = info.dofs;
    say(t('wait.log.system', { n: big(info.dofs), l: info.levels ?? 1, th: info.threads ?? 1 }));
  }
  if (step === 'solve' && info.cgIt !== undefined && info.residual !== undefined) {
    // a further solve in the same step (self weight, refinement) starts counting again
    if (info.cgIt < lastCg.current) { lastCg.current = 0; residuals.current = []; }
    if (info.cgIt > lastCg.current) {
      cgTotal.current += info.cgIt - lastCg.current;
      lastCg.current = info.cgIt;
      residuals.current.push(info.residual);
      s.minRes = Math.min(s.minRes ?? Infinity, info.residual);
    }
  }
  if (step === 'buckling' && info.bkCase !== undefined && info.bkCase !== s.bkCase) {
    s.bkCase = info.bkCase;
    say(t('wait.log.buckling', { i: info.bkCase, n: info.bkCases ?? 1 }));
  }
  if (step === 'nonlinear' && info.nlStep !== undefined && info.nlStep !== s.nlStep) {
    s.nlStep = info.nlStep;
    const c = nlCurve.current;
    if (info.nlFactor !== undefined && (c.length === 0 || c[c.length - 1].f !== info.nlFactor)) {
      c.push({ f: info.nlFactor, u: info.nlUtil ?? 0, d: info.nlDisp ?? 0 });
    }
    say(t('wait.log.nlStep', { i: info.nlStep, f: load(info.nlTarget ?? 0) }));
  }

  function load(f: number) {
    return info.nlKg && info.nlKg > 0 ? fmtForce(f * info.nlKg, props.unit) : `${fmt(f * 100, 0)} %`;
  }

  const elapsed = (now - t0.current) / 1000;
  const cur = steps.indexOf(step);
  const overall = steps.length ? Math.min(1, (Math.max(cur, 0) + Math.max(0, Math.min(1, run.fraction))) / steps.length) : 0;
  const stepTime = (st: Step) => {
    const tm = times.current.get(st);
    if (!tm) return '';
    const sec = ((tm.end ?? now - t0.current) - tm.start) / 1000;
    return `${fmt(sec, sec < 10 ? 1 : 0)} s`;
  };
  const nEl = info.voxels ?? 0;
  const opsPerIt = nEl * OPS_PER_EL_IT;

  return (
    <div class="run-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="run-modal-title">
      <div class="run-modal">
        <div class="rm-head">
          <div class="rm-cube" aria-hidden="true">
            {['f', 'b', 'l', 'r', 't', 'd'].map((k) => <span class={`face ${k}`} key={k} />)}
          </div>
          <div class="rm-title">
            <h2 id="run-modal-title">{t('wait.title')}</h2>
            <p class="muted">{t('wait.subtitle')}</p>
          </div>
          <div class="rm-clock" title={t('wait.elapsed')}>{clock(elapsed)}</div>
        </div>

        <div class="rm-overall">
          <div class="bar"><div style={{ width: `${(overall * 100).toFixed(1)}%` }} /></div>
          <span>{fmt(overall * 100, 0)} %</span>
        </div>

        <div class="rm-body">
          <div class="rm-left">
            <ol class="rm-steps">
              {steps.map((st, i) => {
                const state = i < cur || i < furthest.current && i !== cur ? 'done' : i === cur ? 'active' : 'todo';
                return (
                  <li class={state} key={st}>
                    <span class="mark">{state === 'done' ? '✓' : state === 'active' ? '' : '·'}</span>
                    <span class="name">{t(`wait.step.${st}` as Key)}</span>
                    <span class="time">{stepTime(st)}</span>
                    {state === 'active' && <span class="sub"><span style={{ width: `${Math.round(Math.min(1, run.fraction) * 100)}%` }} /></span>}
                  </li>
                );
              })}
            </ol>
            <div class="rm-log" aria-live="off">
              {log.current.slice(-9).map((l, i) => (
                <div key={i}><span class="ts">[{clock(l.at / 1000)}]</span> {l.text}</div>
              ))}
              <div class="cursor">▍</div>
            </div>
          </div>

          <div class="rm-right">
            <div class="rm-stats">
              <Stat label={t('wait.voxels')} value={info.voxels !== undefined ? big(info.voxels) : '…'} />
              <Stat label={t('wait.voxelSize')} value={info.voxelSize ? `${fmt(info.voxelSize, 2)} mm` : '…'} />
              <Stat label={t('wait.dofs')} value={info.dofs !== undefined ? big(info.dofs) : '…'} title={t('wait.dofsHelp')} />
              <Stat label={t('wait.levels')} value={info.levels !== undefined ? String(info.levels) : '…'} title={t('wait.levelsHelp')} />
              <Stat label={t('wait.threads')} value={String(info.threads ?? 1)} />
              <Stat label={t('wait.cgTotal')} value={big(cgTotal.current)} title={t('wait.cgHelp')} />
            </div>

            {step === 'nonlinear' ? (
              <NlPanel curve={nlCurve.current} info={info} load={load} />
            ) : step === 'buckling' ? (
              <div class="rm-panel">
                <div class="rm-panel-h">{t('wait.bucklingTitle')}</div>
                <div class="rm-big">{t('wait.bucklingCase', { i: info.bkCase ?? 1, n: info.bkCases ?? 1 })}</div>
                <p class="muted small">{t('wait.bucklingText')}</p>
              </div>
            ) : (
              <div class="rm-panel">
                <div class="rm-panel-h">
                  {t('wait.convTitle')}
                  <span class="mono">{step === 'solve' && info.residual !== undefined ? `‖r‖/‖b‖ = ${sci(info.residual)}` : ''}</span>
                </div>
                <Spark values={residuals.current} />
                <div class="rm-sparkfoot muted small">
                  <span>{lastCg.current > 0 ? t('wait.cgIt', { n: lastCg.current }) : t('wait.convWait')}</span>
                  <span>{s.minRes && s.minRes < 1 ? t('wait.digits', { n: fmt(-Math.log10(s.minRes), 1) }) : ''}</span>
                </div>
              </div>
            )}

            {opsPerIt > 0 && (
              <p class="rm-fun small">
                {t('wait.byHand', { ops: sci(opsPerIt), time: humanTime(opsPerIt) })}
              </p>
            )}
          </div>
        </div>

        <div class="rm-fact">
          <span class="rm-fact-tag">{t('wait.factTag')}</span>
          <span key={fact} class="rm-fact-text">{t(`wait.fact${fact + 1}` as Key)}</span>
        </div>

        <div class="rm-foot">
          <small class="muted">{t('wait.hint')}</small>
          <button onClick={props.onCancel}>{t('run.cancel')}</button>
        </div>
      </div>
    </div>
  );
}

function Stat(p: { label: string; value: string; title?: string }) {
  return (
    <div class="rm-stat" title={p.title}>
      <div class="v">{p.value}</div>
      <div class="l">{p.label}</div>
    </div>
  );
}

/** residual history, log scale (one decade per grid line) */
function Spark({ values }: { values: number[] }) {
  const W = 320, H = 110;
  if (values.length < 2) {
    return (
      <svg class="rm-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <line x1="0" y1={H / 2} x2={W} y2={H / 2} class="idle" />
      </svg>
    );
  }
  const lg = values.map((v) => Math.log10(Math.max(v, 1e-12)));
  const hi = Math.max(0, Math.ceil(Math.max(...lg))), lo = Math.min(hi - 1, Math.floor(Math.min(...lg)));
  const n = Math.max(values.length - 1, 1);
  const x = (i: number) => (i / n) * W;
  const y = (v: number) => 6 + ((hi - v) / (hi - lo)) * (H - 12);
  const d = lg.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const grid: number[] = [];
  for (let e = hi; e >= lo; e--) grid.push(e);
  return (
    <svg class="rm-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      {grid.map((e) => <line key={e} x1="0" x2={W} y1={y(e)} y2={y(e)} class="grid" />)}
      <path d={`${d}L${W},${H}L0,${H}Z`} class="area" />
      <path d={d} class="line" />
      <circle cx={x(n)} cy={y(lg[lg.length - 1])} r="3.5" class="dot" />
    </svg>
  );
}

/** load stepping: utilisation over the load, the failure criterion is reached at 100 % */
function NlPanel(p: { curve: { f: number; u: number; d: number }[]; info: RunInfo; load: (f: number) => string }) {
  const { curve, info } = p;
  const W = 320, H = 110;
  const fMax = Math.max(info.nlTarget ?? 0, ...curve.map((c) => c.f), 1e-9) * 1.08;
  const x = (f: number) => (f / fMax) * W;
  const y = (u: number) => H - 4 - Math.min(1.1, u) / 1.1 * (H - 8);
  const d = curve.map((c, i) => `${i ? 'L' : 'M'}${x(c.f).toFixed(1)},${y(c.u).toFixed(1)}`).join('');
  const last = curve[curve.length - 1];
  return (
    <div class="rm-panel">
      <div class="rm-panel-h">
        {t('wait.nlTitle')}
        <span class="mono">{t('wait.nlStep', { n: info.nlStep ?? 0 })}{info.nlTol ? ` · tol ${sci(info.nlTol)}` : ''}</span>
      </div>
      <svg class="rm-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        <line x1="0" x2={W} y1={y(1)} y2={y(1)} class="limit" />
        {info.nlTarget !== undefined && <line x1={x(info.nlTarget)} x2={x(info.nlTarget)} y1="0" y2={H} class="probe" />}
        {curve.length > 1 && <path d={d} class="line" />}
        {last && <circle cx={x(last.f)} cy={y(last.u)} r="3.5" class="dot" />}
      </svg>
      <div class="rm-nlgrid small">
        <span class="muted">{t('wait.nlTry')}</span><b>{p.load(info.nlTarget ?? 0)}</b>
        <span class="muted">{t('wait.nlHeld')}</span><b>{last ? p.load(last.f) : '…'}</b>
        <span class="muted">{t('wait.nlUtil')}</span><b>{last ? `${fmt(last.u * 100, 0)} %` : '…'}</b>
        <span class="muted">{t('wait.nlDisp')}</span><b>{last ? `${fmt(last.d, 2)} mm` : '…'}</b>
        <span class="muted">{t('wait.nlCuts')}</span><b>{info.nlCuts ?? 0}</b>
        <span class="muted rm-newton-l">{t('wait.nlNewton')}</span>
        <b class="rm-newton">{info.nlNewton ? `#${info.nlNewton} · ${sci(info.nlResidual ?? 0)}` : '…'}</b>
      </div>
    </div>
  );
}
