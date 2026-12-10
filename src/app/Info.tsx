import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';

const WIDTH = 280;
const MARGIN = 8;

/**
 * Small ⓘ button that shows an explanatory text in a popover (click / Enter; closes on outside click
 * or Esc). The popover is rendered into <body> with fixed positioning and kept inside the window, so
 * it is never cut off by the side panel or hidden behind the 3D view. The button scales with the
 * font size of the text it belongs to.
 */
/** "i" drawn as a path, so it sits exactly in the middle of its circle whatever the font and line height */
const INFO_GLYPH = (
  <svg viewBox="0 0 16 16" width="100%" height="100%">
    <circle cx="8" cy="4.6" r="1.25" fill="currentColor" />
    <path d="M8 7.4v4.8" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none" />
  </svg>
);

export function Info(props: { text: string; label?: ComponentChildren; class?: string; align?: 'left' | 'right'; up?: boolean }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const tg = e.target as Node;
      if (btn.current?.contains(tg) || pop.current?.contains(tg)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !btn.current) { setPos(null); return; }
    const r = btn.current.getBoundingClientRect();
    const h = pop.current?.offsetHeight ?? 120;
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.min(WIDTH, vw - 2 * MARGIN);
    let left = props.align === 'right' ? r.right - w + 8 : r.left - 8;
    left = Math.max(MARGIN, Math.min(left, vw - w - MARGIN));
    const below = r.bottom + 6, above = r.top - 6 - h;
    let top = props.up ? (above >= MARGIN ? above : below) : below + h <= vh - MARGIN ? below : above;
    top = Math.max(MARGIN, Math.min(top, vh - h - MARGIN));
    setPos({ left, top });
  }, [open, pop.current?.offsetHeight]);

  return (
    <span class={`info-wrap ${props.class ?? ''}`}>
      <button
        ref={btn}
        type="button"
        class={props.label ? 'info-badge' : 'info-btn'}
        aria-label={t('info.more')}
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
      >
        {props.label}
        <span class={props.label ? 'info-i' : 'info-glyph'} aria-hidden="true">{INFO_GLYPH}</span>
      </button>
      {open && createPortal(
        <span ref={pop} class="popover" role="tooltip"
          style={{ left: `${pos?.left ?? -9999}px`, top: `${pos?.top ?? -9999}px`, width: `${Math.min(WIDTH, window.innerWidth - 2 * MARGIN)}px` }}>
          {props.text.split('\n').map((p) => <span class="para">{p}</span>)}
        </span>,
        document.body,
      )}
    </span>
  );
}
