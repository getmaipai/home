import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The text of a search box whose value is kept somewhere slow (the page address).
 * The box shows what was typed at once; the slow copy catches up behind it.
 * A value that arrives from elsewhere (a link, Escape, Back) replaces the text;
 * a value this box sent earlier never does, so a late echo cannot undo typing.
 */
export function useSearchText(stored: string, store: (next: string) => void): readonly [string, (next: string) => void] {
  const [text, setText] = useState(stored);
  const sent = useRef<string[]>([]);
  useEffect(() => {
    const at = sent.current.lastIndexOf(stored);
    if (at >= 0) { sent.current = sent.current.slice(at + 1); return; }
    sent.current = [];
    setText(stored);
  }, [stored]);
  const change = useCallback((next: string) => {
    sent.current.push(next);
    setText(next);
    store(next);
  }, [store]);
  return [text, change] as const;
}
