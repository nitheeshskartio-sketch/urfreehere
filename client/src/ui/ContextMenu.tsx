import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { MenuItem } from './Menu';

/**
 * Right-click menu: the same actions as an item's ⋮ menu, opened where the
 * pointer is. (The chat app never shows the browser's own menu; see ChatApp.)
 */
export function useContextMenu(items: () => MenuItem[], header?: (close: () => void) => ReactNode) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const close = () => setAt(null);

  const onContextMenu = (ev: ReactMouseEvent) => {
    if ((ev.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return;
    ev.preventDefault();
    ev.stopPropagation();
    setAt({ x: ev.clientX, y: ev.clientY });
  };

  const menu = at ? <ContextMenu x={at.x} y={at.y} items={items()} header={header?.(close)} onClose={close} /> : null;
  return { onContextMenu, menu, open: !!at };
}

function ContextMenu({ x, y, items, header, onClose }: { x: number; y: number; items: MenuItem[]; header?: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  // Keep it on screen: flip left/up when there isn't room.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = x + r.width > window.innerWidth - 8 ? Math.max(8, x - r.width) : x;
    const top = y + r.height > window.innerHeight - 8 ? Math.max(8, y - r.height) : y;
    setPos({ left, top });
    el.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true });
  }, [x, y]);

  useEffect(() => {
    const away = (e: Event) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return onClose();
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const list = [...(ref.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];
      const i = list.indexOf(document.activeElement as HTMLElement);
      list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
    };
    // A second right-click elsewhere closes this one (and may open another).
    document.addEventListener('mousedown', away, true);
    document.addEventListener('contextmenu', away, true);
    document.addEventListener('touchstart', away, true);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    document.addEventListener('scroll', onClose, true);
    return () => {
      document.removeEventListener('mousedown', away, true);
      document.removeEventListener('contextmenu', away, true);
      document.removeEventListener('touchstart', away, true);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
      document.removeEventListener('scroll', onClose, true);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      className="fixed z-[60] min-w-[210px] overflow-hidden rounded-lg border border-line bg-panel py-1 shadow-pop"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {header && <div className="border-b border-line px-1.5 pb-1 pt-0.5">{header}</div>}
      {items
        .filter((i) => !i.hidden)
        .map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
              item.onSelect();
            }}
            className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm outline-none transition-colors hover:bg-surface focus-visible:bg-surface ${item.danger ? 'text-danger' : 'text-ink'}`}
          >
            {item.icon && <item.icon className={`size-4 ${item.danger ? '' : 'text-muted'}`} />}
            {item.label}
          </button>
        ))}
    </div>,
    document.body,
  );
}
