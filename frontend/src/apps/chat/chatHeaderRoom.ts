import { useLayoutEffect, useState } from "react";

// The desktop chat header's one definition of "who gets the room". The title always wins over the secondary actions: it keeps at least
// TITLE_FLOOR_CHARS characters (or its whole length when shorter). What does not fit moves into the "..." menu, in a fixed order (Helper first,
// then Show workspace, then Chat settings), and the sub-line drops whole trailing segments, never a cut word. The bell and the activity dot belong to
// the shell and are outside this width. Widths are measured from the header's own container, never the viewport.

export type HeaderAction = "helper" | "workspace" | "settings";

export const TITLE_FLOOR_CHARS = 16;
// Estimated px: the title at 14px medium, the sub-line at 12px, the fixed part of the row (padding, gaps, companion picture, chevron, the show-chats button),
// and each action with its gap. "..." is always inline.
const TITLE_CHAR_PX = 7.6;
const SUBLINE_CHAR_PX = 6.3;
const CHROME_PX = 205;
const MORE_PX = 44;
const ACTION_PX: Record<HeaderAction, number> = { settings: 40, workspace: 140, helper: 96 };
// Highest priority to stay inline first; the cluster is cut from the end of this list.
const STAY_ORDER: readonly HeaderAction[] = ["settings", "workspace", "helper"];

export interface HeaderRoom {
  inline: HeaderAction[];
  overflow: HeaderAction[];
  /** The sub-line cut to whole segments that fit under the title; undefined when there is none. */
  subline: string | undefined;
  /** How many title characters the row leaves. */
  titleChars: number;
}

/** `width` is the header container's content width; null (not measured yet) keeps the whole cluster. */
export function headerRoom(width: number | null, present: readonly HeaderAction[], titleLength: number, subline?: string): HeaderRoom {
  const wanted = STAY_ORDER.filter((action) => present.includes(action));
  if (width === null) return { inline: wanted, overflow: [], subline, titleChars: titleLength };
  const need = Math.min(titleLength, TITLE_FLOOR_CHARS) * TITLE_CHAR_PX;
  const budget = width - CHROME_PX - need;
  let used = MORE_PX;
  const inline: HeaderAction[] = [];
  for (const action of wanted) {
    if (used + ACTION_PX[action] > budget) break;
    used += ACTION_PX[action];
    inline.push(action);
  }
  const titleSpace = Math.max(0, width - CHROME_PX - used);
  let kept = subline;
  if (subline) {
    const parts = subline.split(" · ");
    while (parts.length > 1 && parts.join(" · ").length * SUBLINE_CHAR_PX > titleSpace) parts.pop();
    kept = parts.join(" · ");
  }
  return { inline, overflow: wanted.filter((action) => !inline.includes(action)), subline: kept, titleChars: Math.floor(titleSpace / TITLE_CHAR_PX) };
}

/** The content width of the element this probe sits in (null until measured). Render the probe as a hidden child of the row's parent; it may mount after the first render. */
export function useParentWidth(): { probe: (node: HTMLSpanElement | null) => void; width: number | null } {
  const [node, setNode] = useState<HTMLSpanElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const parent = node?.parentElement;
    if (!parent || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const next = Math.round(entries[entries.length - 1]?.contentRect.width ?? 0);
      if (next > 0) setWidth((prev) => (prev === next ? prev : next));
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [node]);
  return { probe: setNode, width };
}
