/**
 * Step-by-step guide for people who know nothing about simulation. Design rules (from wizard UX research and the
 * question "what does a completely helpless user need?"):
 *  - a short welcome in the middle; once accepted the card floats to its corner and the model stays visible beside it;
 *  - few, numbered steps with plain names; finished steps stay clickable;
 *  - clicking an answer only selects it: the page changes only with the confirm button (bottom right, always there);
 *  - yes is always left of no; every question has a safe "I don't know" answer below them;
 *  - every click into the model is confirmed and can be undone at once; help to find the face sits in the card;
 *  - loads are estimated with everyday things instead of abstract numbers;
 *  - a review step lists all assumptions in words and checks them before the run; a failed or cancelled run is
 *    reported there;
 *  - the guide does not stop at "run": it reads the result out and offers concrete next steps.
 * The guide only drives the normal editor state – everything can be changed in the side panel afterwards.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { fmt, t, type Key } from '../i18n';
import { Icon, type IconName } from './icons';
import type { Vec3 } from '../core/mesh';

export type GuideTool = 'fixed' | 'slide' | 'pin' | 'face' | 'point' | 'circle' | 'bed' | 'none';
type Dir = 'down' | 'up' | '+x' | '-x' | '+y' | '-y' | 'normal';
type SupType = 'fixed' | 'slide' | 'pin';

type Step =
  | 'start' | 'scale' | 'material' | 'printed' | 'bed' | 'bedPick'
  | 'supHave' | 'supType' | 'supPick' | 'moreSups'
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
  /** message of a run that could not start or failed */
  runError: string | null;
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
  /** diameter of a circle load in mm */
  circleD: number;
  setCircleD: (d: number) => void;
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

/** an answer: clicking selects it, the confirm button carries it out */
interface Option {
  key: string;
  icon?: IconName;
  title: string;
  sub?: string;
  act: () => void;
  /** run on selection (e.g. to preview the choice in the 3D view) */
  preview?: () => void;
  /** label of the confirm button for this answer (default: "Next") */
  next?: string;
}

/** the numbered steps the user sees; each groups a few questions */
const PHASES: { key: Key; steps: Step[] }[] = [
  { key: 'guide.phase.material', steps: ['scale', 'material', 'printed', 'bed', 'bedPick'] },
  { key: 'guide.phase.supports', steps: ['supHave', 'supType', 'supPick', 'moreSups'] },
  { key: 'guide.phase.loads', steps: ['loadHave', 'loadType', 'loadPick', 'loadValue', 'moreLoads'] },
  { key: 'guide.phase.review', steps: ['review'] },
  { key: 'guide.phase.result', steps: ['result'] },
];
const PICK_STEPS: Step[] = ['bedPick', 'supPick', 'loadPick'];
/** card width + margins: the part of the 3D view the docked card covers */
const CARD_INSET = 504;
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
  // the answer selected on the current page (null: none yet / the page default)
  const [sel, setSel] = useState<string | null>(null);
  const [supType, setSupType] = useState<SupType>('fixed');
  const [loadTool, setLoadTool] = useState<'face' | 'point' | 'circle'>('face');
  // the print orientation in words, for the review
  const [bedKey, setBedKey] = useState<Key>('print.asFile');
  // furthest numbered step reached (finished steps stay clickable)
  const [reached, setReached] = useState(0);
  // a run started from the review did not lead to a result: why (shown in the review)
  const [failed, setFailed] = useState<{ msg: string | null } | null>(null);
  const awaiting = useRef(false);
  const cur = stack[stack.length - 1];
  const phase = PHASES.findIndex((ph) => ph.steps.includes(cur.step));
  const pick = PICK_STEPS.includes(cur.step);
  const centred = cur.step === 'start';
  // effects of an earlier render can run after the guide was closed (e.g. closed right away): they read this
  const live = useRef(p.open && p.screen === 'edit');
  live.current = p.open && p.screen === 'edit';
  const cardRef = useRef<HTMLDivElement>(null);
  const flyFrom = useRef<DOMRect | null>(null);

  const go = (step: Step, n?: number) => {
    setStack([...stack, { step, n }]);
    setSel(null);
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
    setSel(null);
  };
  const close = () => {
    // a question step had switched the click tool off: hand the editor its usual first tool back
    if (!pick && p.tool === 'none') p.setTool('fixed');
    p.setOpen(false);
  };
  const begin = () => {
    flyFrom.current = cardRef.current?.getBoundingClientRect() ?? null;
    go(p.sizeHint ? 'scale' : 'material');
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
  // a result arrived: the run went through
  useEffect(() => {
    if (p.screen === 'result') awaiting.current = false;
  }, [p.screen]);
  // back in the editor without a result: the run could not start, failed or was cancelled (or the user went back)
  useEffect(() => {
    if (cur.step !== 'result' || p.screen !== 'edit' || p.running) return;
    if (awaiting.current) setFailed({ msg: p.runError });
    awaiting.current = false;
    setStack([...stack.slice(0, -1), { step: 'review' }]);
  }, [cur.step, p.screen, p.running]);
  // after "yes" on the welcome the card floats from the middle into its corner
  useLayoutEffect(() => {
    const from = flyFrom.current, el = cardRef.current;
    flyFrom.current = null;
    if (!from || !el || typeof el.animate !== 'function') return;
    const to = el.getBoundingClientRect();
    const dx = from.left + from.width / 2 - (to.left + to.width / 2), dy = from.top + from.height / 2 - (to.top + to.height / 2);
    el.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width})`, opacity: 0.6 }, { transform: 'none', opacity: 1 }],
      { duration: 450, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
  }, [cur.step]);

  // the docked card covers the right of the 3D view: the view centres the model in the rest (not on phones: the card
  // sits at the bottom there; not on the welcome: that is in the middle)
  const cardShown = p.open && !p.running && !centred
    && (p.screen === 'edit' || (p.screen === 'result' && cur.step === 'result' && !!p.verdict));
  useEffect(() => {
    p.onInset(cardShown && window.innerWidth > 600 ? CARD_INSET : 0);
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

  const kgText = (kg: number) => `${fmt(kg * p.forceFactor, kg * p.forceFactor < 1 ? 1 : 0)} ${p.unit}`;
  const viewHelp = (
    <details class="guide-views">
      <summary>{t('guide.cantSee')}</summary>
      <p class="muted small">{t('guide.turnHelp')}</p>
      <div class="guide-viewbtns">
        {VIEWS.map((v) => <button class="small" onClick={() => p.viewFrom(v.dir)}>{t(v.key)}</button>)}
      </div>
    </details>
  );
  const toSupports = () => go(entry(1));
  const toLoads = () => go(entry(2));
  const afterMaterial = (id: string) => (p.isPrintable(id) ? go('printed') : (p.setPrinted(false), toSupports()));

  // the page: a question with answers (selected by click, carried out by the confirm button) or free content
  let title = '';
  let body: preact.ComponentChildren = null;
  // shown below the answers
  let after: preact.ComponentChildren = null;
  let opts: Option[] | null = null;
  // how the answers are laid out: a yes/no pair (yes left, no right, "don't know" below) or a list
  let layout: 'yesno' | 'list' | 'two' = 'list';
  let preset: string | null = null;
  // a plain choice: clicking an answer carries it out at once (no confirm button)
  let instant = false;
  let next: { label: string; disabled?: boolean; onClick: () => void } | null = null;
  const loadIdx = Math.min(cur.n ?? 0, p.loads.length - 1);
  const ld = p.loads[loadIdx];
  const yes = (sub: string, act: () => void, icon: IconName = 'check'): Option => ({ key: 'yes', icon, title: t('guide.yes'), sub, act });
  const no = (sub: string, act: () => void, icon: IconName = 'close'): Option => ({ key: 'no', icon, title: t('guide.no'), sub, act });
  const dunno = (sub: string, act: () => void): Option => ({ key: 'dunno', title: t('guide.dunno'), sub, act });

  switch (cur.step) {
    case 'start':
      break;
    case 'scale': {
      const h = p.sizeHint;
      title = t(h?.hint === 'tooLarge' ? 'guide.scaleLarge' : 'guide.scaleSmall', { size: fmt(h?.size ?? 0, 2) });
      body = <p>{t('guide.scaleText')}</p>;
      const factors = h?.hint === 'tooLarge' ? [0.1, 0.001] : [10, 25.4, 1000];
      opts = [
        ...factors.map((f): Option => ({
          key: String(f), title: t(`guide.scale.${f}` as Key), sub: t('warn.scaleBy', { f: fmt(f, f < 1 ? 3 : f === 25.4 ? 1 : 0) }),
          act: () => { p.onRescale(f); go('material'); },
        })),
        { key: 'keep', icon: 'check', title: t('guide.scaleKeep'), act: () => go('material') },
      ];
      break;
    }
    case 'material':
      title = t('guide.material');
      layout = 'two';
      preset = p.matId;
      opts = [
        ...p.quickMaterials.map((m): Option => ({ key: m.id, title: m.label, sub: m.sub, act: () => { p.onMaterial(m.id); afterMaterial(m.id); } })),
        ...(p.quickMaterials.some((m) => m.id === p.matId) ? []
          : [{ key: p.matId, title: p.matLabel, sub: t('guide.materialChosen'), act: () => afterMaterial(p.matId) }]),
        dunno(t('guide.materialDunno'), () => { p.onMaterial('pla'); afterMaterial('pla'); }),
      ];
      after = (
        <button class="link guide-more" onClick={() => { setSel(null); p.onMoreMaterials(); }}>
          <Icon name="table" size={16} />{t('guide.materialMore')}
        </button>
      );
      break;
    case 'printed':
      title = t('guide.printed');
      layout = 'yesno';
      instant = true;
      opts = [
        yes(t('guide.printedYes'), () => { p.setPrinted(true); go('bed'); }, 'printer'),
        no(t('guide.printedNo'), () => { p.setPrinted(false); toSupports(); }),
        dunno(t('guide.printedDunno'), () => { p.setPrinted(true); p.setPrintVec([0, 0, 1]); setBedKey('print.asFile'); toSupports(); }),
      ];
      break;
    case 'bed': {
      const bed = (v: Vec3, k: Key) => () => { p.setPrintVec(v); setBedKey(k); toSupports(); };
      const show = (v: Vec3) => () => p.setPrintVec(v);
      title = t('guide.bed');
      body = <p>{t('guide.bedText')}</p>;
      layout = 'two';
      opts = [
        { key: 'file', icon: 'bedUp', title: t('print.asFile'), sub: t('guide.bedAsFile'), act: bed([0, 0, 1], 'print.asFile'), preview: show([0, 0, 1]) },
        { key: 'pick', icon: 'pick', title: t('print.pickFace'), sub: t('guide.bedPickText'), act: () => { p.setTool('bed'); go('bedPick'); } },
        { key: 'x', icon: 'bedSideX', title: t('print.sideX'), act: bed([1, 0, 0], 'print.sideX'), preview: show([1, 0, 0]) },
        { key: 'y', icon: 'bedSideY', title: t('print.sideY'), act: bed([0, 1, 0], 'print.sideY'), preview: show([0, 1, 0]) },
        { ...dunno(t('guide.bedDunno'), bed([0, 0, 1], 'print.asFile')), preview: show([0, 0, 1]) },
      ];
      break;
    }
    case 'bedPick':
      title = t('guide.bedPick');
      body = viewHelp;
      break;
    case 'supHave':
      title = t('guide.supHave', { n: p.supports.length });
      opts = [
        { key: 'keep', icon: 'check', title: t('guide.keep'), sub: t('guide.supKeep'), act: toLoads },
        { key: 'add', icon: 'supports', title: t('guide.addOne'), sub: t('guide.supAdd'), act: () => go('supType') },
        { key: 'redo', icon: 'reset', title: t('guide.redo'), sub: t('guide.supRedo'), act: () => { p.clearSupports(); go('supType'); } },
      ];
      break;
    case 'supType': {
      const choose = (ty: SupType) => () => { setSupType(ty); p.setTool(ty); go('supPick', p.supports.length); };
      title = t(p.supports.length ? 'guide.supTypeMore' : 'guide.supType');
      instant = true;
      body = <p class="muted small">{t('guide.supTypeText')}</p>;
      opts = [
        ...(['fixed', 'slide', 'pin'] as const).map((ty): Option => ({ key: ty, icon: ty, title: t(`guide.sup.${ty}` as Key), sub: t(`guide.sup.${ty}Text` as Key), act: choose(ty) })),
        dunno(t('guide.supDunno'), choose('fixed')),
      ];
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
      if (marked) next = { label: t('guide.rightNext'), onClick: () => { p.setTool('none'); go('moreSups'); } };
      break;
    }
    case 'moreSups':
      title = t('guide.moreSups');
      instant = true;
      body = <p class="muted small">{t('guide.moreSupsText')}</p>;
      layout = 'yesno';
      opts = [
        yes(t('guide.moreSupsYes'), () => go('supType'), 'supports'),
        no(t('guide.moreSupsNo'), toLoads),
      ];
      break;
    case 'loadHave':
      title = t('guide.loadHave', { n: p.loads.length });
      opts = [
        { key: 'keep', icon: 'check', title: t('guide.keep'), sub: t('guide.loadKeep'), act: () => go('review') },
        { key: 'change', icon: 'loads', title: t('guide.loadChange'), sub: p.loads.map((l) => kgText(l.kg)).join(' · '), act: () => go('loadValue', 0) },
        { key: 'add', icon: 'loads', title: t('guide.addOne'), sub: t('guide.loadAdd'), act: () => go('loadType') },
        { key: 'redo', icon: 'reset', title: t('guide.redo'), sub: t('guide.loadRedo'), act: () => { p.clearLoads(); go('loadType'); } },
      ];
      break;
    case 'loadType': {
      const choose = (tool: 'face' | 'point' | 'circle') => () => { setLoadTool(tool); p.setTool(tool); go('loadPick', p.loads.length); };
      title = t(p.loads.length ? 'guide.loadTypeMore' : 'guide.loadType');
      instant = true;
      body = <p class="muted small">{t('guide.loadTypeText')}</p>;
      opts = [
        { key: 'face', icon: 'face', title: t('guide.load.face'), sub: t('guide.load.faceText'), act: choose('face') },
        { key: 'circle', icon: 'circle', title: t('guide.load.circle'), sub: t('guide.load.circleText'), act: choose('circle') },
        { key: 'point', icon: 'point', title: t('guide.load.point'), sub: t('guide.load.pointText'), act: choose('point') },
        dunno(t('guide.loadDunno'), choose('face')),
      ];
      break;
    }
    case 'loadPick':
      title = t('guide.loadPick');
      body = (
        <>
          <p>{t(loadTool === 'circle' ? 'guide.loadPickCircle' : 'guide.loadPickText')}</p>
          {loadTool === 'circle' && (
            <label class="guide-row">
              {t('load.diameter')}
              <input type="number" min={0.1} step={1} style={{ width: '80px' }} value={p.circleD}
                onInput={(e) => p.setCircleD(Math.max(0.1, +(e.target as HTMLInputElement).value || 0))} />
              mm
            </label>
          )}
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
            {(['normal', 'down', 'up'] as Dir[]).map((d) => (
              <button class={`guide-choice ${ld.dir === d ? 'on' : ''}`} aria-pressed={ld.dir === d} onClick={() => p.updLoad(ld.id, { dir: d })}>
                <span><strong>{t(`guide.dir.${d}` as Key)}</strong><small>{t(`guide.dir.${d}Text` as Key)}</small></span>
              </button>
            ))}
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
      layout = 'yesno';
      instant = true;
      opts = [
        yes(t('guide.moreLoadsYes'), () => go('loadType'), 'loads'),
        no(t('guide.moreLoadsNo'), () => go('review')),
      ];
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
          <button class="link" onClick={() => { setFailed(null); go(entry(ph)); }}>{t('guide.change')}</button>
        </li>
      );
      title = t('guide.review');
      body = (
        <>
          {failed && (
            <div class="guide-failed" role="alert">
              <Icon name="warn" size={18} />
              {failed.msg
                ? <div><strong>{t('guide.failed')}</strong><p>{failed.msg}</p><small>{t('guide.failedHelp')}</small></div>
                : <div><strong>{t('guide.cancelled')}</strong></div>}
            </div>
          )}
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
      next = {
        label: t(failed ? 'guide.runAgain' : 'guide.run'), disabled: problems.length > 0,
        onClick: () => { setFailed(null); awaiting.current = true; go('result'); p.onRun(); },
      };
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
        </>
      );
      after = (
        <>
          {!good && <p class="muted small">{t('guide.act.thicker')}</p>}
          <p class="muted small">{t('guide.trust')}</p>
        </>
      );
      opts = [
        ...(!good && v.governing === 'layer' && p.printed
          ? [{ key: 'bed', icon: 'bedSideX', title: t('guide.act.bed'), sub: t('guide.act.bedText'), act: redo('bed') } as Option] : []),
        { key: 'material', icon: 'material', title: t(good ? 'guide.act.compare' : 'guide.act.material'), sub: t(good ? 'guide.act.compareText' : 'guide.act.materialText'), act: redo('material') },
        { key: 'load', icon: 'loads', title: t(good ? 'guide.act.more' : 'guide.act.load'), sub: t(good ? 'guide.act.moreText' : 'guide.act.loadText'), act: redo(entry(2)) },
        ...(!good && p.onOptimize
          ? [{ key: 'design', icon: 'run', title: t('guide.act.design'), sub: t('guide.act.designText'), act: () => { p.setOpen(false); p.onOptimize!(); } } as Option] : []),
        { key: 'done', icon: 'check', title: t('guide.act.done'), sub: t('guide.act.doneText'), act: () => p.setOpen(false), next: t('guide.done') },
      ];
      break;
    }
  }

  // the welcome: short, in the middle, yes left and no right
  if (cur.step === 'start') {
    return (
      <div class="guide centred">
        <div class="guide-card guide-welcome" ref={cardRef} role="dialog" aria-label={t('guide.title')}>
          <h3>{t('guide.start')}</h3>
          <p>{t('guide.startText')}</p>
          <div class="guide-choices yesno">
            <button class="guide-choice primary-choice" onClick={begin}>
              <Icon name="check" size={24} /><span><strong>{t('guide.startGo')}</strong></span>
            </button>
            <button class="guide-choice" data-guide-exit onClick={close}>
              <Icon name="close" size={24} /><span><strong>{t('guide.startSkip')}</strong></span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const chosen = sel ?? preset;
  const picked = opts?.find((o) => o.key === chosen) ?? null;
  if (opts && !instant) next = { label: picked?.next ?? t('guide.next'), disabled: !picked, onClick: () => picked?.act() };
  const optButton = (o: Option) => (
    <button class={`guide-choice ${o.key === chosen ? 'on' : ''} ${o.key === 'dunno' ? 'dunno' : ''}`} aria-pressed={o.key === chosen}
      onClick={() => { if (instant) { o.act(); return; } setSel(o.key); o.preview?.(); }} onDblClick={() => { if (!instant) o.act(); }}>
      {o.icon && <Icon name={o.icon} size={24} />}
      <span><strong>{o.title}</strong>{o.sub && <small>{o.sub}</small>}</span>
    </button>
  );

  return (
    <div class={`guide ${pick ? 'pick' : 'ask'} ${p.screen === 'result' ? 'at-result' : ''}`}>
      <div class="guide-card" ref={cardRef} role="dialog" aria-label={t('guide.title')}>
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
        {pick && <div class="guide-tag"><Icon name="pick" size={14} />{t('guide.clickModel')}</div>}
        <h3>{title}</h3>
        {body}
        {opts && (
          <div class={`guide-choices ${layout}`}>
            {opts.map(optButton)}
          </div>
        )}
        {after}
        <div class="guide-foot">
          {stack.length > 1 && cur.step !== 'result' ? <button class="link" onClick={back}>{t('guide.back')}</button> : <span />}
          <button class="link muted" data-guide-exit onClick={close}>{t('guide.exit')}</button>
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
