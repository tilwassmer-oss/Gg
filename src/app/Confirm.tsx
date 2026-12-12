/**
 * Centred question with a yes and a no answer (yes always left, as everywhere in the app). Esc and a click beside
 * the card answer no.
 */
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';

export function Confirm(p: {
  title: string;
  children?: ComponentChildren;
  yes: string;
  no: string;
  onYes: () => void;
  onNo: () => void;
  /** the yes answer discards something (red) */
  danger?: boolean;
  wide?: boolean;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); p.onNo(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [p.onNo]);
  return (
    <div class="modal confirm-back" onClick={p.onNo}>
      <div class={`dialog confirm ${p.wide ? 'wide' : ''}`} role="alertdialog" aria-modal="true" aria-label={p.title} onClick={(e) => e.stopPropagation()}>
        <h2>{p.title}</h2>
        {p.children}
        <div class="row confirm-actions">
          <button class={p.danger ? 'danger' : 'primary'} data-confirm-yes onClick={p.onYes}>{p.yes}</button>
          <button data-confirm-no autoFocus onClick={p.onNo}>{p.no}</button>
        </div>
      </div>
    </div>
  );
}
