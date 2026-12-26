// CODE-UX-03: a Code session that finishes or asks for approval while another session or tab is open tells you. The tab title carries a count, the rows
// already carry the state (rowMarker), and a browser notification appears only when the person already allowed notifications. The text never says what the
// session was doing: no title, no code, no file. This hook never asks for permission; that needs a tap somewhere the person chooses.
import { i18n } from "@lingui/core";
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { CodeSession } from "./codeApi";
import { rowMarker } from "./codeList";

export type AttentionKind = "finished" | "needs_you" | "stopped";
export interface AttentionEvent { id: string; kind: AttentionKind }

const BUSY = new Set(["queued", "starting", "working"]);
const COUNT_PREFIX = /^\(\d+\) /;

/** Sessions that changed to a state the person should hear about since `before`. The open session counts only when its tab is hidden. */
export function attentionEvents(before: readonly CodeSession[], after: readonly CodeSession[], currentId: string | undefined, hidden: boolean): AttentionEvent[] {
  const previous = new Map(before.map((row) => [row.id, row.state]));
  const events: AttentionEvent[] = [];
  for (const row of after) {
    const was = previous.get(row.id);
    if (was === undefined || was === row.state || row.archived_at) continue;
    if (row.id === currentId && !hidden) continue;
    if (row.state === "needs_you") events.push({ id: row.id, kind: "needs_you" });
    else if (row.state === "done" && BUSY.has(was)) events.push({ id: row.id, kind: "finished" });
    else if ((row.state === "failed" || row.state === "blocked") && BUSY.has(was)) events.push({ id: row.id, kind: "stopped" });
  }
  return events;
}

/** How many sessions ask for you or finished unseen. The session in view is left out unless the tab is hidden. */
export function attentionCount(rows: readonly CodeSession[], currentId: string | undefined, hidden: boolean): number {
  return rows.filter((row) => {
    if (row.archived_at) return false;
    const marker = rowMarker(row, hidden ? undefined : currentId);
    return marker === "needs_you" ? !(row.id === currentId && !hidden) : marker === "unread";
  }).length;
}

const wordsFor = (kind: AttentionKind): string => kind === "needs_you" ? i18n._({ id: "A session needs you", message: "A session needs you" })
  : kind === "stopped" ? i18n._({ id: "A session stopped", message: "A session stopped" }) : i18n._({ id: "A session finished", message: "A session finished" });

function notifyAllowed(events: readonly AttentionEvent[]): void {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  for (const event of events) {
    try { new Notification(wordsFor(event.kind), { tag: `code-${event.id}-${event.kind}` }); } catch { /* a refused notification is not an error for the page */ }
  }
}

// P3-PORT-P4-ATTENTION: the chat shell mounts this hook for every admitted person ("shell"), and the old Code screen mounts it too ("screen", it knows
// which session is in view). While a screen instance is mounted the shell instance stands down, so a count or an alert never happens twice.
export type AttentionHost = "screen" | "shell";
let screensMounted = 0;
const hostListeners = new Set<() => void>();
const subscribeHosts = (listener: () => void) => { hostListeners.add(listener); return () => { hostListeners.delete(listener); }; };
const moveScreens = (by: number) => { screensMounted += by; hostListeners.forEach((listener) => listener()); };

export function useCodeAttention(rows: readonly CodeSession[], currentId: string | undefined, host: AttentionHost = "screen"): void {
  const screenUp = useSyncExternalStore(subscribeHosts, () => screensMounted > 0, () => false);
  const active = host === "screen" || !screenUp;
  useEffect(() => {
    if (host !== "screen") return;
    moveScreens(1);
    return () => moveScreens(-1);
  }, [host]);
  const previous = useRef<readonly CodeSession[] | null>(null);
  const hiddenNow = () => typeof document !== "undefined" && document.hidden;
  useEffect(() => {
    if (active && previous.current && rows.length) notifyAllowed(attentionEvents(previous.current, rows, currentId, hiddenNow()));
    previous.current = rows;
  }, [rows, currentId, active]);
  const count = attentionCount(rows, currentId, hiddenNow());
  // The shell rewrites the title on every page or status change, so the count is put back after each rewrite and taken off when the page goes.
  useEffect(() => {
    if (typeof document === "undefined" || !active) return;
    const apply = () => {
      const bare = document.title.replace(COUNT_PREFIX, "");
      const want = count > 0 ? `(${count}) ${bare}` : bare;
      if (document.title !== want) document.title = want;
    };
    apply();
    const target = document.querySelector("title");
    const observer = target && typeof MutationObserver !== "undefined" ? new MutationObserver(apply) : null;
    if (observer && target) observer.observe(target, { childList: true, characterData: true, subtree: true });
    const onVisible = () => apply();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisible);
      document.title = document.title.replace(COUNT_PREFIX, "");
    };
  }, [count, active]);
}
