// MUSIC-PLAYBACK-01-f (SF-05): a fixed-row windowed list. A queue of a few thousand songs draws only the rows in view and a few
// either side; two spacer items keep the scroll height true. Short lists draw every row, so nothing changes for them.
import { useEffect, useRef, useState, type ReactNode } from "react";

/** Lists shorter than this draw every row. */
export const VIRTUAL_MIN_ROWS = 60;
const OVERSCAN = 6;
const FALLBACK_VIEWPORT = 800;

export interface RowRange { start: number; end: number; before: number; after: number }

/** The rows to draw: `top` is how far the list's first row is above the viewport top (0 when it is not scrolled past yet). */
export function visibleRange(count: number, rowHeight: number, top: number, viewport: number, overscan = OVERSCAN): RowRange {
  if (count <= 0) return { start: 0, end: 0, before: 0, after: 0 };
  const first = Math.min(count - 1, Math.max(0, Math.floor(top / rowHeight)));
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, first + Math.ceil(viewport / rowHeight) + overscan);
  return { start, end, before: start * rowHeight, after: (count - end) * rowHeight };
}

function scrollParentOf(node: HTMLElement): HTMLElement | null {
  for (let at = node.parentElement; at; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowY;
    if (overflow === "auto" || overflow === "scroll") return at;
  }
  return null;
}

export function VirtualRows<T extends { key: string }>({ rows, rowHeight, className, renderRow, ...rest }: { rows: readonly T[]; rowHeight: number; className?: string; renderRow: (row: T, index: number) => ReactNode } & Record<`data-${string}`, string>) {
  const list = useRef<HTMLUListElement | null>(null);
  const windowed = rows.length >= VIRTUAL_MIN_ROWS;
  const [range, setRange] = useState<RowRange>(() => visibleRange(rows.length, rowHeight, 0, FALLBACK_VIEWPORT));
  useEffect(() => {
    const node = list.current;
    if (!windowed || !node) return;
    const parent = scrollParentOf(node);
    let frame = 0;
    const measure = () => {
      frame = 0;
      const box = node.getBoundingClientRect();
      const edge = parent ? parent.getBoundingClientRect().top : 0;
      const viewport = (parent ? parent.clientHeight : window.innerHeight) || FALLBACK_VIEWPORT;
      const next = visibleRange(rows.length, rowHeight, Math.max(0, edge - box.top), viewport);
      setRange((prev) => prev.start === next.start && prev.end === next.end ? prev : next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    const target: HTMLElement | Window = parent ?? window;
    target.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => { target.removeEventListener("scroll", schedule); window.removeEventListener("resize", schedule); if (frame) cancelAnimationFrame(frame); };
  }, [windowed, rows.length, rowHeight]);
  const shown = windowed ? range : { start: 0, end: rows.length, before: 0, after: 0 };
  return (
    <ul ref={list} className={className} {...rest}>
      {shown.before > 0 ? <li aria-hidden="true" style={{ height: shown.before }} /> : null}
      {rows.slice(shown.start, shown.end).map((row, offset) => renderRow(row, shown.start + offset))}
      {shown.after > 0 ? <li aria-hidden="true" style={{ height: shown.after }} /> : null}
    </ul>
  );
}
