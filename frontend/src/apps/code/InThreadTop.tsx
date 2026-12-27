// R3-ADMININLINE: a note that belongs at the top of a thread's scrolling content (before the first message), so it scrolls away with the thread
// and never pins under the header. The kit thread has no top slot, so the note is drawn into a host placed just before the message group.
import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

const GROUP = '[data-slot="aui_message-group"]';

export function InThreadTop({ box, children }: { box: RefObject<HTMLElement | null>; children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const root = box.current;
    if (!root) return;
    const mine = document.createElement("div");
    mine.setAttribute("data-slot", "thread-top-note");
    const place = () => {
      const group = root.querySelector(GROUP);
      if (!group?.parentElement) return;
      if (mine.parentElement !== group.parentElement) group.parentElement.insertBefore(mine, group);
      setHost((current) => current ?? mine);
    };
    place();
    const watch = new MutationObserver(place);
    watch.observe(root, { childList: true, subtree: true });
    return () => { watch.disconnect(); mine.remove(); setHost(null); };
  }, [box]);
  return host ? createPortal(children, host) : null;
}
