import { useEffect, useRef, type ReactNode } from 'react';
import { create } from 'zustand';
import type { UnitSystem } from '../domain/types';
import { UNITS_FOR, type LengthUnit } from '../domain/units';
import { dismiss, useStore } from '../data/store';

/* ---------- icons ---------- */

const PATHS: Record<string, string> = {
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  box: 'M3 7l9-4 9 4v10l-9 4-9-4V7zM3 7l9 4 9-4M12 11v10',
  cart: 'M3 4h2l2.5 11h10L20 7H7M9 20a1 1 0 100-2 1 1 0 000 2zM17 20a1 1 0 100-2 1 1 0 000 2z',
  users: 'M16 19v-1a4 4 0 00-4-4H7a4 4 0 00-4 4v1M9.5 10a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM21 19v-1a4 4 0 00-3-3.8M15.5 3.2a3.5 3.5 0 010 6.6',
  gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.3l2-1.5-2-3.4-2.3.9a7 7 0 00-2.2-1.3L14 3h-4l-.4 2.4a7 7 0 00-2.2 1.3l-2.3-.9-2 3.4 2 1.5a7 7 0 000 2.6l-2 1.5 2 3.4 2.3-.9a7 7 0 002.2 1.3L10 21h4l.4-2.4a7 7 0 002.2-1.3l2.3.9 2-3.4-2-1.5c.1-.4.1-.9.1-1.3z',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  x: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  undo: 'M9 7L4 12l5 5M4 12h10a6 6 0 010 12h-2',
  redo: 'M15 7l5 5-5 5M20 12H10a6 6 0 000 12h2',
  video: 'M3 7h12v10H3zM15 10l6-3v10l-6-3',
  ruler: 'M3 16L16 3l5 5L8 21zM7 12l2 2M10 9l2 2M13 6l2 2',
  door: 'M6 21V3h12v18M4 21h16M14 12h.01',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 018 0v3',
  mic: 'M12 3a3 3 0 00-3 3v5a3 3 0 006 0V6a3 3 0 00-3-3zM6 11a6 6 0 0012 0M12 17v4',
  barcode: 'M4 6v12M7 6v12M10 6v12M13 6v12M16 6v12M19 6v12',
  move: 'M5 12h14M14 7l5 5-5 5',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  layers: 'M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5',
  cube: 'M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM12 12l8-4.5M12 12v9M12 12L4 7.5',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4',
  alert: 'M12 4l9 16H3L12 4zM12 10v4M12 17h.01',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 5l12 7-12 7V5z',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  history: 'M4 12a8 8 0 108-8 8 8 0 00-6 3M4 4v4h4M12 8v4l3 2',
};

export function Icon({ name, size = 20 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? PATHS.box} />
    </svg>
  );
}

/* ---------- dialog ---------- */

export function Sheet({
  title, onClose, children, footer, wide,
}: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => {
      if (d?.open) d.close();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`sheet${wide ? ' wide' : ''}`}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="sheet-head">
        <h2>{title}</h2>
        <button className="btn ghost icon" onClick={onClose} aria-label="Close">
          <Icon name="x" />
        </button>
      </div>
      <div className="sheet-body">{children}</div>
      {footer && <div className="sheet-foot">{footer}</div>}
    </dialog>
  );
}

export function Confirm({
  title, children, confirmLabel, danger, onConfirm, onClose,
}: { title: string; children: ReactNode; confirmLabel: string; danger?: boolean; onConfirm: () => void; onClose: () => void }) {
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className={`btn ${danger ? 'danger' : 'primary'}`} onClick={() => { onConfirm(); onClose(); }}>{confirmLabel}</button>
        </>
      }
    >
      {children}
    </Sheet>
  );
}

/* ---------- notices ---------- */

export function Notices() {
  const notices = useStore((s) => s.notices);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {notices.map((n) => (
        <div key={n.id} className={`toast ${n.kind}`}>
          <span>{n.text}</span>
          {n.action && (
            <button onClick={() => { n.action!(); dismiss(n.id); }}>{n.actionLabel ?? 'Undo'}</button>
          )}
        </div>
      ))}
    </div>
  );
}

/* ---------- unit preference ---------- */

interface UnitPref {
  /** 0 = large unit (m / ft), 1 = small unit (cm / in). */
  which: 0 | 1;
  toggle: () => void;
}

export const useUnitPref = create<UnitPref>((set) => ({
  which: (typeof localStorage !== 'undefined' && localStorage.getItem('hb.unit') === '1' ? 1 : 0) as 0 | 1,
  toggle: () =>
    set((s) => {
      const which = (s.which ? 0 : 1) as 0 | 1;
      try {
        localStorage.setItem('hb.unit', String(which));
      } catch { /* ignore */ }
      return { which };
    }),
}));

export function useUnit(system: UnitSystem): LengthUnit {
  return UNITS_FOR[system][useUnitPref((s) => s.which)];
}

export function UnitToggle({ system }: { system: UnitSystem }) {
  const { which, toggle } = useUnitPref();
  const [a, b] = UNITS_FOR[system];
  return (
    <div className="seg" role="group" aria-label="Entry unit">
      <button aria-pressed={which === 0} onClick={() => which !== 0 && toggle()}>{a}</button>
      <button aria-pressed={which === 1} onClick={() => which !== 1 && toggle()}>{b}</button>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children}
    </div>
  );
}
