/**
 * Step-by-step guide after an import: one question or request at a time, in the middle of the 3D view. Questions
 * are answered with large buttons; requests to click on the model move the card to the top so the model stays
 * free. The guide only drives the normal editor state (material, print, supports, loads, mode) – everything it
 * sets can be changed in the side panel afterwards.
 */
import { useEffect, useState } from 'preact/hooks';
import { fmt, t, type Key } from '../i18n';
import { Icon, type IconName } from './icons';

export type GuideTool = 'fixed' | 'slide' | 'pin' | 'face' | 'point' | 'bed' | 'none';
type Dir = 'down' | 'up' | '+x' | '-x' | '+y' | '-y' | 'normal';

type Step =
  | 'offer' | 'scale' | 'material' | 'printed' | 'bed' | 'bedPick'
  | 'supType' | 'supPick' | 'loadType' | 'loadPick' | 'loadValue' | 'moreLoads' | 'mode' | 'go';

export interface GuideProps {
  tool: string;
  setTool: (t: GuideTool) => void;
  supports: number;
  loads: { id: number; kg: number; dir: string; shape: string; color: string }[];
  updLoad: (id: number, p: { kg?: number; dir?: Dir }) => void;
  unit: string;
  forceFactor: number;
  sizeHint: { hint: 'tooSmall' | 'tooLarge'; size: number } | null;
  onRescale: (f: number) => void;
  quickMaterials: { id: string; label: string; sub: string }[];
  matId: string;
  onMaterial: (id: string) => void;
  onMoreMaterials: () => void;
  isPrintable: (id: string) => boolean;
  printed: boolean;
  setPrinted: (on: boolean) => void;
  setPrintVec: (v: [number, number, number]) => void;
  advanced: boolean;
  mode: string;
  setMode: (m: 'fast' | 'accurate') => void;
  onRun: () => void;
  onClose: () => void;
}

const PHASES: { key: Key; steps: Step[] }[] = [
  { key: 'guide.phase.model', steps: ['offer', 'scale'] },
  { key: 'guide.phase.material', steps: ['material', 'printed', 'bed', 'bedPick'] },
  { key: 'guide.phase.supports', steps: ['supType', 'supPick'] },
  { key: 'guide.phase.loads', steps: ['loadType', 'loadPick', 'loadValue', 'moreLoads'] },
  { key: 'guide.phase.run', steps: ['mode', 'go'] },
];
const PICK_STEPS: Step[] = ['bedPick', 'supPick', 'loadPick'];

export function Guide(p: GuideProps) {
  const [stack, setStack] = useState<{ step: Step; load?: number }[]>([{ step: 'offer' }]);
  const [supType, setSupType] = useState<'fixed' | 'slide' | 'pin'>('fixed');
  const cur = stack[stack.length - 1];
  const go = (step: Step, load?: number) => setStack([...stack, { step, load }]);
  const back = () => {
    if (stack.length < 2) return;
    p.setTool('none');
    // pick steps that are already done would move on at once: go back past them
    let n = stack.length - 1;
    while (n > 1 && (stack[n - 1].step === 'bedPick' || stack[n - 1].step === 'loadPick')) n--;
    setStack(stack.slice(0, n));
  };
  // leaving keeps the active tool: the editor goes on where the guide stopped
  const close = () => p.onClose();

  // the bed face is picked in the 3D view: the editor drops the tool afterwards
  useEffect(() => {
    if (cur.step === 'bedPick' && p.tool !== 'bed') go('supType');
  }, [cur.step, p.tool]);
  // a load is one click: go on to its size right away
  useEffect(() => {
    if (cur.step === 'loadPick' && p.loads.length > (cur.load ?? 0)) { p.setTool('none'); go('loadValue', cur.load ?? 0); }
  }, [cur.step, p.loads.length]);
  // keep the pick tool active while a pick step is shown (a click on a marked face removes it, the tool stays)
  useEffect(() => {
    if (cur.step === 'supPick' && p.tool !== supType) p.setTool(supType);
  }, [cur.step]);

  const pick = PICK_STEPS.includes(cur.step);
  const phase = PHASES.findIndex((ph) => ph.steps.includes(cur.step));
  const choice = (icon: IconName | null, title: string, sub: string | null, onClick: () => void, on = false) => (
    <button class={`guide-choice ${on ? 'on' : ''}`} onClick={onClick}>
      {icon && <Icon name={icon} size={22} />}
      <span><strong>{title}</strong>{sub && <small>{sub}</small>}</span>
    </button>
  );

  let title: string;
  let body: preact.ComponentChildren = null;
  let next: { label: string; disabled?: boolean; onClick: () => void } | null = null;

  const afterMaterial = (id: string) => (p.isPrintable(id) ? go('printed') : (p.setPrinted(false), go('supType')));
  const loadIdx = Math.min(cur.load ?? 0, p.loads.length - 1);
  const ld = p.loads[loadIdx];

  switch (cur.step) {
    case 'offer':
      title = t('guide.offer');
      body = (
        <>
          <p>{t('guide.offerText')}</p>
          <div class="guide-choices two">
            {choice('check', t('guide.yes'), t('guide.offerYes'), () => go(p.sizeHint ? 'scale' : 'material'))}
            {choice('close', t('guide.no'), t('guide.offerNo'), close)}
          </div>
        </>
      );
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
        <div class="guide-choices">
          {p.quickMaterials.map((m) => choice(null, m.label, m.sub, () => { p.onMaterial(m.id); afterMaterial(m.id); }, m.id === p.matId))}
          {choice('material', t('guide.materialMore'), t('guide.materialMoreText'), p.onMoreMaterials)}
        </div>
      );
      next = { label: t('guide.next'), onClick: () => afterMaterial(p.matId) };
      break;
    case 'printed':
      title = t('guide.printed');
      body = (
        <div class="guide-choices two">
          {choice('printer', t('guide.yes'), t('guide.printedYes'), () => { p.setPrinted(true); go('bed'); })}
          {choice('close', t('guide.no'), t('guide.printedNo'), () => { p.setPrinted(false); go('supType'); })}
        </div>
      );
      break;
    case 'bed':
      title = t('guide.bed');
      body = (
        <>
          <p>{t('guide.bedText')}</p>
          <div class="guide-choices">
            {choice('bedUp', t('print.asFile'), t('guide.bedAsFile'), () => { p.setPrintVec([0, 0, 1]); go('supType'); })}
            {choice('bedSideX', t('print.sideX'), null, () => { p.setPrintVec([1, 0, 0]); go('supType'); })}
            {choice('bedSideY', t('print.sideY'), null, () => { p.setPrintVec([0, 1, 0]); go('supType'); })}
            {choice('pick', t('print.pickFace'), t('guide.bedPickText'), () => { p.setTool('bed'); go('bedPick'); })}
          </div>
        </>
      );
      break;
    case 'bedPick':
      title = t('guide.bedPick');
      break;
    case 'supType':
      title = t(p.supports ? 'guide.supTypeMore' : 'guide.supType');
      body = (
        <div class="guide-choices">
          {(['fixed', 'slide', 'pin'] as const).map((ty) =>
            choice(ty, t(`guide.sup.${ty}` as Key), t(`guide.sup.${ty}Text` as Key), () => { setSupType(ty); p.setTool(ty); go('supPick'); }))}
        </div>
      );
      break;
    case 'supPick':
      title = t(`guide.supPick.${supType}` as Key);
      body = <p>{p.supports ? t('guide.supCount', { n: p.supports }) : t('guide.supPickText')}</p>;
      next = {
        label: t('guide.next'), disabled: p.supports === 0,
        onClick: () => { p.setTool('none'); go('loadType'); },
      };
      break;
    case 'loadType':
      title = t(p.loads.length ? 'guide.loadTypeMore' : 'guide.loadType');
      body = (
        <div class="guide-choices two">
          {choice('face', t('guide.load.face'), t('guide.load.faceText'), () => { p.setTool('face'); go('loadPick', p.loads.length); })}
          {choice('point', t('guide.load.point'), t('guide.load.pointText'), () => { p.setTool('point'); go('loadPick', p.loads.length); })}
        </div>
      );
      break;
    case 'loadPick': {
      const added = p.loads.length > (cur.load ?? 0);
      title = t('guide.loadPick');
      body = <p>{added ? t('guide.loadPicked') : t('guide.loadPickText')}</p>;
      break;
    }
    case 'loadValue':
      title = t('guide.loadValue', { n: loadIdx + 1 });
      body = ld && (
        <>
          <div class="guide-amount">
            <span class="swatch" style={{ background: ld.color }} />
            <input type="number" min={0} step={0.1} value={+(ld.kg * p.forceFactor).toFixed(4)} aria-label={t('load.amount')}
              onInput={(e) => p.updLoad(ld.id, { kg: Math.max(0, +(e.target as HTMLInputElement).value || 0) / p.forceFactor })} />
            <span>{p.unit}</span>
          </div>
          <p class="muted small">{t('guide.loadValueText')}</p>
          <p><strong>{t('guide.loadDir')}</strong></p>
          <div class="guide-choices">
            {(['normal', 'down', 'up'] as Dir[]).map((d) => choice(null, t(`guide.dir.${d}` as Key), null, () => p.updLoad(ld.id, { dir: d }), ld.dir === d))}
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
        label: t('guide.next'), disabled: !ld || ld.kg <= 0,
        onClick: () => (loadIdx + 1 < p.loads.length ? go('loadValue', loadIdx + 1) : go('moreLoads')),
      };
      break;
    case 'moreLoads':
      title = t('guide.moreLoads');
      body = (
        <div class="guide-choices two">
          {choice('loads', t('guide.yes'), t('guide.moreLoadsYes'), () => go('loadType'))}
          {choice('check', t('guide.no'), t('guide.moreLoadsNo'), () => go(p.advanced ? 'go' : 'mode'))}
        </div>
      );
      break;
    case 'mode':
      title = t('guide.mode');
      body = (
        <div class="guide-choices two">
          {choice('run', t('run.fast'), t('run.fastHelp'), () => { p.setMode('fast'); go('go'); }, p.mode === 'fast')}
          {choice('check', t('run.accurate'), t('run.accurateHelp'), () => { p.setMode('accurate'); go('go'); }, p.mode === 'accurate')}
        </div>
      );
      break;
    case 'go':
      title = t('guide.go');
      body = <p>{t('guide.goText', { s: p.supports, l: p.loads.length })}</p>;
      next = { label: t('guide.run'), onClick: () => { p.onClose(); p.onRun(); } };
      break;
  }

  return (
    <div class={`guide ${pick ? 'pick' : 'ask'}`}>
      <div class="guide-card" role="dialog" aria-label={t('guide.title')}>
        <div class="guide-phases">
          {PHASES.map((ph, i) => <span class={i < phase ? 'done' : i === phase ? 'cur' : ''}>{t(ph.key)}</span>)}
        </div>
        <h3>{title}</h3>
        {body}
        <div class="guide-foot">
          {stack.length > 1 ? <button class="link" onClick={back}>{t('guide.back')}</button> : <span />}
          <button class="link muted" onClick={close}>{t('guide.exit')}</button>
          {next && <button class="primary" disabled={next.disabled} onClick={next.onClick}>{next.label}</button>}
        </div>
      </div>
    </div>
  );
}
