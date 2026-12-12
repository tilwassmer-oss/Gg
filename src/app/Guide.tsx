/**
 * Step-by-step guide for people who know nothing about simulation. Design rules (from wizard UX research and the
 * question "what does a completely helpless user need?"):
 *  - the model stays visible: the card is docked beside it, never a dimmed overlay;
 *  - few, numbered steps with plain names; finished steps stay clickable; "next" buttons say where they lead;
 *  - every question has a safe "I don't know" answer, so nobody gets stuck;
 *  - every click into the model is confirmed ("is the marked face right?") and can be undone at once;
 *  - help to find the face (fixed views, how to turn the model) sits right in the card;
 *  - loads are estimated with everyday things instead of abstract numbers;
 *  - a review step lists all assumptions in words and checks them before the run;
 *  - the guide does not stop at "run": it reads the result out and offers concrete next steps.
 * The guide only drives the normal editor state – everything can be changed in the side panel afterwards.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { fmt, t, type Key } from '../i18n';
import { Icon, type IconName } from './icons';
import type { Vec3 } from '../core/mesh';

export type GuideTool = 'fixed' | 'slide' | 'pin' | 'face' | 'point' | 'bed' | 'none';
type Dir = 'down' | 'up' | '+x' | '-x' | '+y' | '-y' | 'normal';
type SupType = 'fixed' | 'slide' | 'pin';

type Step =
  | 'start' | 'scale' | 'material' | 'printed' | 'bed' | 'bedPick'
  | 'supHave' | 'supType' | 'supPick'
  | 'loadHave' | 'loadType' | 'loadPick' | 'loadValue' | 'moreLoads'
  | 'review' | 'result';

export interface GuideVerdict {
  vkey: string;
  title: string;
  text: string;
  governing: string;
}

export interface GuideProps {
  open: boolean;
  setOpen: (open: boolean) => void;
  screen: 'edit' | 'result' | 'design';
  running: boolean;
  tool: string;
  setTool: (t: GuideTool) => void;
  supports: { id: number; type: string }[];
  undoSupport: () => void;
  clearSupports: () => void;
  loads: { id: number; kg: number; dir: string; color: string }[];
  updLoad: (id: number, p: { kg?: number; dir?: Dir }) => void;
  removeLoad: (id: number) => void;
  clearLoads: () => void;
  unit: string;
  forceFactor: number;
  sizeHint: { hint: 'tooSmall' | 'tooLarge'; size: number } | null;
  onRescale: (f: number) => void;
  quickMaterials: { id: string; label: string; sub: string }[];
  matId: string;
  matLabel: string;
  onMaterial: (id: string) => void;
  onMoreMaterials: () => void;
  isPrintable: (id: string) => boolean;
  printed: boolean;
  setPrinted: (on: boolean) => void;
  setPrintVec: (v: Vec3) => void;
  mode: string;
  setMode: (m: 'fast' | 'accurate') => void;
  onRun: () => void;
  verdict: GuideVerdict | null;
  onEdit: () => void;
  onOptimize: (() => void) | null;
  viewFrom: (dir: Vec3) => void;
  /** width of the canvas the card covers on the right (0: none), so the 3D view can centre the model beside it */
  onInset: (px: number) => void;
}

/** the numbered steps the user sees; each groups a few questions */
const PHASES: { key: Key; steps: Step[] }[] = [
  { key: 'guide.phase.material', steps: ['scale', 'material', 'printed', 'bed', 'bedPick'] },
  { key: 'guide.phase.supports', steps: ['supHave', 'supType', 'supPick'] },
  { key: 'guide.phase.loads', steps: ['loadHave', 'loadType', 'loadPick', 'loadValue', 'moreLoads'] },
  { key: 'guide.phase.review', steps: ['review'] },
  { key: 'guide.phase.result', steps: ['result'] },
];
const PICK_STEPS: Step[] = ['bedPick', 'supPick', 'loadPick'];
/** everyday things to estimate a load (kg) */
const EVERYDAY: { key: Key; kg: number }[] = [
  { key: 'guide.kg.phone', kg: 0.2 },
  { key: 'guide.kg.water', kg: 1 },
  { key: 'guide.kg.laptop', kg: 2 },
  { key: 'guide.kg.crate', kg: 15 },
  { key: 'guide.kg.person', kg: 80 },
];
/** fixed views to find a face (direction from the model towards the camera; Z is up) */
const VIEWS: { key: Key; dir: Vec3 }[] = [
  { key: 'guide.view.front', dir: [0, -1, 0.25] },
  { key: 'guide.view.back', dir: [0, 1, 0.25] },
  { key: 'guide.view.left', dir: [-1, 0, 0.25] },
  { key: 'guide.view.right', dir: [1, 0, 0.25] },
  { key: 'guide.view.top', dir: [0.01, -0.2, 1] },
  { key: 'guide.view.bottom', dir: [0.01, -0.2, -1] },
  { key: 'guide.view.reset', dir: [0.6, -1, 0.7] },
];

export function Guide(p: GuideProps) {
  // `n` of a step: the load it is about (loadPick/loadValue) or the supports present when the pick began (supPick)
  const [stack, setStack] = useState<{ step: Step; n?: number }[]>([{ step: 'start' }]);
  const [supType, setSupType] = useState<SupType>('fixed');
  const [loadTool, setLoadTool] = useState<'face' | 'point'>('face');
  // the print orientation in words, for the review
  const [bedKey, setBedKey] = useState<Key>('print.asFile');
  // furthest numbered step reached (finished steps stay clickable)
  const [reached, setReached] = useState(0);
  const cur = stack[stack.length - 1];
  const phase = PHASES.findIndex((ph) => ph.steps.includes(cur.step));
  const pick = PICK_STEPS.includes(cur.step);
  // effects of an earlier render can run after the guide was closed (e.g. closed right away): they read this
  const live = useRef(p.open && p.screen === 'edit');
  live.current = p.open && p.screen === 'edit';

  const go = (step: Step, n?: number) => {
    setStack([...stack, { step, n }]);
    const ph = PHASES.findIndex((x) => x.steps.includes(step));
    if (ph > reached) setReached(ph);
  };
  /** first question of a numbered step: what is already set is offered to keep */
  const entry = (ph: number): Step =>
    ph === 0 ? 'material' : ph === 1 ? (p.supports.length ? 'supHave' : 'supType')
      : ph === 2 ? (p.loads.length ? 'loadHave' : 'loadType') : ph === 3 ? 'review' : 'result';
  const back = () => {
    if (stack.length < 2) return;
    // pick steps that are already done would move on at once: go back past them
    let n = stack.length - 1;
    while (n > 1 && PICK_STEPS.includes(stack[n - 1].step)) n--;
    setStack(stack.slice(0, n));
  };
  const close = () => {
    // a question step had switched the click tool off: hand the editor its usual first tool back
    if (!pick && p.tool === 'none') p.setTool('fixed');
    p.setOpen(false);
  };

  // clicks into the model only act in pick steps: a question step must not add a support by accident
  useEffect(() => {
    if (!live.current) return;
    if (cur.step === 'supPick') { if (p.tool !== supType) p.setTool(supType); }
    else if (!pick && p.tool !== 'none') p.setTool('none');
  }, [cur.step, p.open, p.screen]);
  // the bed face is picked in the 3D view: the editor drops the tool afterwards
  useEffect(() => {
    if (cur.step === 'bedPick' && p.tool !== 'bed') { setBedKey('guide.bedPicked'); go(entry(1)); }
  }, [cur.step, p.tool]);
  // a load is one click: go on to its size right away
  useEffect(() => {
    if (cur.step === 'loadPick' && p.loads.length > (cur.n ?? 0)) { p.setTool('none'); go('loadValue', cur.n ?? 0); }
  }, [cur.step, p.loads.length]);
  // back in the editor without a new result (run failed or cancelled, or the user went back): show the review
  useEffect(() => {
    if (cur.step === 'result' && p.screen === 'edit' && !p.running) setStack([...stack.slice(0, -1), { step: 'review' }]);
  }, [cur.step, p.screen, p.running]);

  // the docked card covers the right of the 3D view: the view centres the model in the rest (not on phones: the card
  // sits at the bottom there)
  const cardShown = p.open && !p.running && (p.screen === 'edit' || (p.screen === 'result' && cur.step === 'result' && !!p.verdict));
  useEffect(() => {
    p.onInset(cardShown && window.innerWidth > 600 ? 444 : 0);
  }, [cardShown]);
  useEffect(() => () => p.onInset(0), []);

  if (p.running || p.screen === 'design') return null;
  if (!p.open) {
    if (p.screen !== 'edit') return null;
    return (
      <button class="guide-resume" onClick={() => p.setOpen(true)}>
        <Icon name="forward" size={16} />{t(stack.length > 1 ? 'guide.resume' : 'guide.title')}
      </button>
    );
  }
  if (p.screen === 'result' && cur.step !== 'result') return null;

  const choice = (icon: IconName | null, title: string, sub: string | null, onClick: () => void, on = false, cls = '') => (
    <button class={`guide-choice ${on ? 'on' : ''} ${cls}`} onClick={onClick}>
      {icon && <Icon name={icon} size={24} />}
      <span><strong>{title}</strong>{sub && <small>{sub}</small>}</span>
    </button>
  );
  const dunno = (sub: string, onClick: () => void) => choice(null, t('guide.dunno'), sub, onClick, false, 'dunno');
  const toSupports = () => go(entry(1));
  const toLoads = () => go(entry(2));
  const afterMaterial = (id: string) => (p.isPrintable(id) ? go('printed') : (p.setPrinted(false), toSupports()));
  const viewHelp = (
    <details class="guide-views">
      <summary>{t('guide.cantSee')}</summary>
      <p class="muted small">{t('guide.turnHelp')}</p>
      <div class="guide-viewbtns">
        {VIEWS.map((v) => <button class="small" onClick={() => p.viewFrom(v.dir)}>{t(v.key)}</button>)}
      </div>
    </details>
  );
  const kgText = (kg: number) => `${fmt(kg * p.forceFactor, kg * p.forceFactor < 1 ? 1 : 0)} ${p.unit}`;

  let title = '';
  let body: preact.ComponentChildren = null;
  let next: { label: string; disabled?: boolean; onClick: () => void } | null = null;
  const loadIdx = Math.min(cur.n ?? 0, p.loads.length - 1);
  const ld = p.loads[loadIdx];

  switch (cur.step) {
    case 'start':
      title = t('guide.start');
      body = (
        <>
          <p>{t('guide.startText')}</p>
          <ol class="guide-preview">
            {PHASES.slice(0, 3).map((ph) => <li><strong>{t(ph.key)}</strong> – {t(`${ph.key}Q` as Key)}</li>)}
          </ol>
          <p class="muted small">{t('guide.startNote')}</p>
        </>
      );
      next = { label: t('guide.startGo'), onClick: () => go(p.sizeHint ? 'scale' : 'material') };
      break;
    case 'scale': {
      const h = p.sizeHint;
      title = t(h?.hint === 'tooLarge' ? 'guide.scaleLarge' : 'guide.scaleSmall', { size: fmt(h?.size ?? 0, 2) });
      const factors = h?.hint === 'tooLarge' ? [0.1, 0.001] : [10, 25.4, 1000];
      body = (
        <>
          <p>{t('guide.scaleText')}</p>
          <div class="guide-choices">
            {factors.map((f) => choice(null, t(`guide.scale.${f}` as Key), t('warn.scaleBy', { f: fmt(f, f < 1 ? 3 : f === 25.4 ? 1 : 0) }), () => { p.onRescale(f); go('material'); }))}
            {choice('check', t('guide.scaleKeep'), null, () => go('material'))}
          </div>
        </>
      );
      break;
    }
    case 'material':
      title = t('guide.material');
      body = (
        <div class="guide-choices two">
          {p.quickMaterials.map((m) => choice(null, m.label, m.sub, () => { p.onMaterial(m.id); afterMaterial(m.id); }, m.id === p.matId))}
          {choice('table', t('guide.materialMore'), t('guide.materialMoreText'), p.onMoreMaterials)}
          {dunno(t('guide.materialDunno'), () => { p.onMaterial('pla'); afterMaterial('pla'); })}
        </div>
      );
      next = { label: t('guide.keepMaterial', { m: p.matLabel }), onClick: () => afterMaterial(p.matId) };
      break;
    case 'printed':
      title = t('guide.printed');
      body = (
        <div class="guide-choices">
          {choice('printer', t('guide.yes'), t('guide.printedYes'), () => { p.setPrinted(true); go('bed'); })}
          {choice('close', t('guide.no'), t('guide.printedNo'), () => { p.setPrinted(false); toSupports(); })}
          {dunno(t('guide.printedDunno'), () => { p.setPrinted(true); p.setPrintVec([0, 0, 1]); setBedKey('print.asFile'); toSupports(); })}
        </div>
      );
      break;
    case 'bed': {
      const bed = (v: Vec3, k: Key) => () => { p.setPrintVec(v); setBedKey(k); toSupports(); };
      title = t('guide.bed');
      body = (
        <>
          <p>{t('guide.bedText')}</p>
          <div class="guide-choices two">
            {choice('bedUp', t('print.asFile'), t('guide.bedAsFile'), bed([0, 0, 1], 'print.asFile'))}
            {choice('pick', t('print.pickFace'), t('guide.bedPickText'), () => { p.setTool('bed'); go('bedPick'); })}
            {choice('bedSideX', t('print.sideX'), null, bed([1, 0, 0], 'print.sideX'))}
            {choice('bedSideY', t('print.sideY'), null, bed([0, 1, 0], 'print.sideY'))}
            {dunno(t('guide.bedDunno'), bed([0, 0, 1], 'print.asFile'))}
          </div>
        </>
      );
      break;
    }
    case 'bedPick':
      title = t('guide.bedPick');
      body = viewHelp;
      break;
    case 'supHave':
      title = t('guide.supHave', { n: p.supports.length });
      body = (
        <div class="guide-choices">
          {choice('check', t('guide.keep'), t('guide.supKeep'), toLoads)}
          {choice('supports', t('guide.addOne'), t('guide.supAdd'), () => go('supType'))}
          {choice('reset', t('guide.redo'), t('guide.supRedo'), () => { p.clearSupports(); go('supType'); })}
        </div>
      );
      break;
    case 'supType': {
      const choose = (ty: SupType) => () => { setSupType(ty); p.setTool(ty); go('supPick', p.supports.length); };
      title = t(p.supports.length ? 'guide.supTypeMore' : 'guide.supType');
      body = (
        <>
          <p class="muted small">{t('guide.supTypeText')}</p>
          <div class="guide-choices">
            {(['fixed', 'slide', 'pin'] as const).map((ty) => choice(ty, t(`guide.sup.${ty}` as Key), t(`guide.sup.${ty}Text` as Key), choose(ty)))}
            {dunno(t('guide.supDunno'), choose('fixed'))}
          </div>
        </>
      );
      break;
    }
    case 'supPick': {
      const marked = p.supports.length > (cur.n ?? 0);
      title = marked ? t('guide.supMarked') : t(`guide.supPick.${supType}` as Key);
      body = marked ? (
        <>
          <p>{t('guide.supMarkedText')}</p>
          <div class="guide-row">
            <button class="secondary" onClick={p.undoSupport}><Icon name="undo" size={16} />{t('guide.undo')}</button>
            <span class="muted small">{t('guide.supMoreFaces')}</span>
          </div>
        </>
      ) : (
        <>
          <p>{t('guide.supPickText')}</p>
          {viewHelp}
        </>
      );
      if (marked) next = { label: t('guide.rightNext', { s: t(PHASES[2].key) }), onClick: () => { p.setTool('none'); toLoads(); } };
      break;
    }
    case 'loadHave':
      title = t('guide.loadHave', { n: p.loads.length });
      body = (
        <div class="guide-choices">
          {choice('check', t('guide.keep'), t('guide.loadKeep'), () => go('review'))}
          {choice('loads', t('guide.loadChange'), p.loads.map((l) => kgText(l.kg)).join(' · '), () => go('loadValue', 0))}
          {choice('loads', t('guide.addOne'), t('guide.loadAdd'), () => go('loadType'))}
          {choice('reset', t('guide.redo'), t('guide.loadRedo'), () => { p.clearLoads(); go('loadType'); })}
        </div>
      );
      break;
    case 'loadType': {
      const choose = (tool: 'face' | 'point') => () => { setLoadTool(tool); p.setTool(tool); go('loadPick', p.loads.length); };
      title = t(p.loads.length ? 'guide.loadTypeMore' : 'guide.loadType');
      body = (
        <>
          <p class="muted small">{t('guide.loadTypeText')}</p>
          <div class="guide-choices">
            {choice('face', t('guide.load.face'), t('guide.load.faceText'), choose('face'))}
            {choice('point', t('guide.load.point'), t('guide.load.pointText'), choose('point'))}
            {dunno(t('guide.loadDunno'), choose('face'))}
          </div>
        </>
      );
      break;
    }
    case 'loadPick':
      title = t('guide.loadPick');
      body = (
        <>
          <p>{t('guide.loadPickText')}</p>
          {viewHelp}
        </>
      );
      break;
    case 'loadValue': {
      title = t(p.loads.length > 1 ? 'guide.loadValueN' : 'guide.loadValue', { n: loadIdx + 1 });
      const isNew = stack.length > 1 && stack[stack.length - 2].step === 'loadPick';
      body = ld && (
        <>
          {isNew && (
            <div class="guide-row guide-ok">
              <Icon name="check" size={16} /><span>{t('guide.loadMarked')}</span>
              <button class="link" onClick={() => { p.removeLoad(ld.id); p.setTool(loadTool); setStack(stack.slice(0, -1)); }}>
                {t('guide.loadRepick')}
              </button>
            </div>
          )}
          <p class="muted small">{t('guide.loadValueText')}</p>
          <div class="guide-kg">
            {EVERYDAY.map((e) => (
              <button class={`guide-chip ${Math.abs(ld.kg - e.kg) < 1e-9 ? 'on' : ''}`} onClick={() => p.updLoad(ld.id, { kg: e.kg })}>
                {t(e.key)}<small>{kgText(e.kg)}</small>
              </button>
            ))}
          </div>
          <div class="guide-amount">
            <span class="swatch" style={{ background: ld.color }} />
            <span class="muted small">{t('guide.exact')}</span>
            <input type="number" min={0} step={0.1} value={+(ld.kg * p.forceFactor).toFixed(4)} aria-label={t('load.amount')}
              onInput={(e) => p.updLoad(ld.id, { kg: Math.max(0, +(e.target as HTMLInputElement).value || 0) / p.forceFactor })} />
            <span>{p.unit}</span>
          </div>
          <p class="muted small">{t('guide.shockTip')}</p>
          <p class="guide-sub"><strong>{t('guide.loadDir')}</strong> <span class="muted small">{t('guide.loadDirText')}</span></p>
          <div class="guide-choices">
            {(['normal', 'down', 'up'] as Dir[]).map((d) => choice(null, t(`guide.dir.${d}` as Key), t(`guide.dir.${d}Text` as Key), () => p.updLoad(ld.id, { dir: d }), ld.dir === d))}
            <label class="guide-other">
              {t('guide.dirOther')}
              <select value={['+x', '-x', '+y', '-y'].includes(ld.dir) ? ld.dir : ''}
                onChange={(e) => p.updLoad(ld.id, { dir: (e.target as HTMLSelectElement).value as Dir })}>
                <option value="" disabled>–</option>
                {(['+x', '-x', '+y', '-y'] as Dir[]).map((d) => <option value={d}>{t(`dir.${d}` as Key)}</option>)}
              </select>
            </label>
          </div>
        </>
      );
      next = {
        label: loadIdx + 1 < p.loads.length ? t('guide.nextLoad', { n: loadIdx + 2 }) : t('guide.next'),
        disabled: !ld || ld.kg <= 0,
        onClick: () => (loadIdx + 1 < p.loads.length ? go('loadValue', loadIdx + 1) : go('moreLoads')),
      };
      break;
    }
    case 'moreLoads':
      title = t('guide.moreLoads');
      body = (
        <div class="guide-choices">
          {choice('check', t('guide.no'), t('guide.moreLoadsNo'), () => go('review'))}
          {choice('loads', t('guide.yes'), t('guide.moreLoadsYes'), () => go('loadType'))}
        </div>
      );
      break;
    case 'review': {
      const sup = p.supports.length
        ? Object.entries(count(p.supports.map((s) => s.type))).map(([ty, n]) => `${n} × ${t(`guide.supShort.${ty}` as Key)}`).join(', ')
        : null;
      const lds = p.loads.length
        ? p.loads.map((l) => `${kgText(l.kg)} ${t(`guide.dirShort.${l.dir}` as Key)}`).join(' · ')
        : null;
      const problems: string[] = [];
      if (!p.supports.length) problems.push(t('guide.chkNoSup'));
      if (!p.loads.length) problems.push(t('guide.chkNoLoad'));
      if (p.loads.some((l) => l.kg <= 0)) problems.push(t('guide.chkZero'));
      const row = (ph: number, value: string | null) => (
        <li class={value ? '' : 'bad'}>
          <Icon name={value ? 'check' : 'warn'} size={16} />
          <span><strong>{t(PHASES[ph].key)}:</strong> {value ?? t('guide.missing')}</span>
          <button class="link" onClick={() => go(entry(ph))}>{t('guide.change')}</button>
        </li>
      );
      title = t('guide.review');
      body = (
        <>
          <ul class="guide-summary">
            {row(0, `${p.matLabel}${p.printed ? ` · ${t('guide.printedShort', { b: t(bedKey) })}` : ''}`)}
            {row(1, sup)}
            {row(2, lds)}
          </ul>
          {problems.length > 0 && <p class="error">{problems.join(' ')}</p>}
          <label class="check guide-accurate">
            <input type="checkbox" checked={p.mode === 'accurate'} onChange={(e) => p.setMode((e.target as HTMLInputElement).checked ? 'accurate' : 'fast')} />
            <span>{t('guide.accurate')} <small class="muted">– {t('guide.accurateText')}</small></span>
          </label>
          <p class="muted small">{t('guide.reviewNote')}</p>
        </>
      );
      next = { label: t('guide.run'), disabled: problems.length > 0, onClick: () => { go('result'); p.onRun(); } };
      break;
    }
    case 'result': {
      const v = p.verdict;
      if (!v) return null;
      const good = v.vkey === 'green';
      const redo = (step: Step) => () => { go(step); p.onEdit(); };
      title = v.title;
      body = (
        <>
          <p class={`guide-verdict ${v.vkey}`}>{v.text}</p>
          <p class="muted small">{t(good ? 'guide.resGood' : 'guide.resBad')}</p>
          <p class="guide-sub"><strong>{t(good ? 'guide.resNextGood' : 'guide.resNextBad')}</strong></p>
          <div class="guide-choices">
            {!good && v.governing === 'layer' && p.printed && choice('bedSideX', t('guide.act.bed'), t('guide.act.bedText'), redo('bed'))}
            {choice('material', t(good ? 'guide.act.compare' : 'guide.act.material'), t(good ? 'guide.act.compareText' : 'guide.act.materialText'), redo('material'))}
            {choice('loads', t(good ? 'guide.act.more' : 'guide.act.load'), t(good ? 'guide.act.moreText' : 'guide.act.loadText'), redo(entry(2)))}
            {!good && p.onOptimize && choice('run', t('guide.act.design'), t('guide.act.designText'), () => { p.setOpen(false); p.onOptimize!(); })}
          </div>
          {!good && <p class="muted small">{t('guide.act.thicker')}</p>}
          <p class="muted small">{t('guide.trust')}</p>
        </>
      );
      next = { label: t('guide.done'), onClick: () => p.setOpen(false) };
      break;
    }
  }

  return (
    <div class={`guide ${pick ? 'pick' : 'ask'} ${p.screen === 'result' ? 'at-result' : ''}`}>
      <div class="guide-card" role="dialog" aria-label={t('guide.title')}>
        {cur.step !== 'start' && (
          <ol class="guide-steps">
            {PHASES.map((ph, i) => {
              const done = i < phase || (i <= reached && i !== phase);
              // a finished step can be opened again (not the result: that needs a run)
              const can = i !== phase && i <= reached && i < 4 && p.screen === 'edit';
              return (
                <li class={i === phase ? 'cur' : done ? 'done' : ''}>
                  <button disabled={!can} onClick={() => go(entry(i))} aria-current={i === phase ? 'step' : undefined}>
                    <span class="n">{done ? <Icon name="check" size={12} /> : i + 1}</span>
                    <span class="l">{t(ph.key)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        {pick && <div class="guide-tag"><Icon name="pick" size={14} />{t('guide.clickModel')}</div>}
        <h3>{title}</h3>
        {body}
        <div class="guide-foot">
          {stack.length > 1 && cur.step !== 'result' ? <button class="link" onClick={back}>{t('guide.back')}</button> : <span />}
          <button class="link muted" onClick={close}>{t(cur.step === 'start' ? 'guide.startSkip' : 'guide.exit')}</button>
          {next && <button class="primary" disabled={next.disabled} onClick={next.onClick}>{next.label}</button>}
        </div>
      </div>
    </div>
  );
}

function count(xs: string[]): Record<string, number> {
  const r: Record<string, number> = {};
  for (const x of xs) r[x] = (r[x] ?? 0) + 1;
  return r;
}
