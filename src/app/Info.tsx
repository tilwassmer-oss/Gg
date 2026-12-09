import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';

/** Small ⓘ button that shows an explanatory text in a popover (click / Enter; closes on outside click or Esc). */
export function Info(props: { text: string; label?: ComponentChildren; class?: string; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <span class={`info-wrap ${props.class ?? ''}`} ref={root}>
      <button
        type="button"
        class={props.label ? 'info-badge' : 'info-btn'}
        aria-label={t('info.more')}
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
      >
        {props.label ?? 'i'}
        {props.label && <span class="info-i">i</span>}
      </button>
      {open && (
        <span class={`popover ${props.align === 'right' ? 'right' : ''}`} role="tooltip">
          {props.text.split('\n').map((p) => <span class="para">{p}</span>)}
        </span>
      )}
    </span>
  );
}
