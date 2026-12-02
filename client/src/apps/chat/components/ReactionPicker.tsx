import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EmojiGrid } from './ExpressionPicker';

/** "+" on a message: react with any emoji (search and recent emoji included). */
export function ReactionPicker({ x, y, onPick, onClose }: { x: number; y: number; onPick: (emoji: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: y + r.height > window.innerHeight - 8 ? Math.max(8, y - r.height) : y,
    });
  }, [x, y]);
  useEffect(() => {
    const away = (e: Event) => !ref.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', away, true);
    document.addEventListener('touchstart', away, true);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away, true);
      document.removeEventListener('touchstart', away, true);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="React with any emoji"
      className="fixed z-[60] flex h-[340px] w-[min(320px,calc(100vw-16px))] flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-pop"
      style={{ left: pos.left, top: pos.top }}
    >
      <EmojiGrid
        onPick={(em) => {
          onPick(em);
          onClose();
        }}
      />
    </div>,
    document.body,
  );
}
