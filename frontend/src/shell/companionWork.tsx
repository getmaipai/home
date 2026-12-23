import { useCallback, useEffect, useState, type ReactNode } from "react";
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "@/lib/api";
import { useIncognitoContext } from "@/shell/incognitoContext";

// COMP-05: one place that turns a companion's standing-work rows (the same replies the Tasks tab reads) into the avatar's quiet marker.
// Priority: needs you, then working, then done since the person last opened the Tasks tab. A reply with no rows draws nothing.

export type WorkMarker = "needs-you" | "working" | "done" | null;
type Row = { kind?: string; state: string; needs_you?: boolean; created_at?: string; updated_at?: string };

const SEEN_EVENT = "maipai.companion-work-seen";
const seenKey = (companionId: string) => `maipai.companion-work-seen.${companionId}`;

export function readWorkSeenAt(companionId: string): number {
  try { return Number(localStorage.getItem(seenKey(companionId))) || 0; } catch { return 0; }
}

/** Called when the Tasks tab opens: finished work up to now no longer shows the done marker. */
export function markCompanionWorkSeen(companionId: string): void {
  try { localStorage.setItem(seenKey(companionId), String(Date.now())); } catch { /* storage may be blocked; the marker then clears on reload only */ }
  window.dispatchEvent(new CustomEvent(SEEN_EVENT, { detail: companionId }));
}

export function companionWorkMarker(rows: readonly Row[] | null | undefined, seenAt: number): WorkMarker {
  // Chats are not work. A schedule or a watch that is simply active is standing, not busy, so only its finish counts.
  const work = (rows ?? []).filter((row) => row.kind !== "chat");
  if (work.some((row) => row.needs_you)) return "needs-you";
  if (work.some((row) => (row.state === "running" || row.state === "queued" || row.state === "working") && row.kind !== "schedule" && row.kind !== "watch")) return "working";
  if (work.some((row) => row.state === "done" && Date.parse(row.updated_at ?? row.created_at ?? "") > seenAt)) return "done";
  return null;
}

export function useWorkSeenAt(companionId: string | null | undefined): number {
  const [seenAt, setSeenAt] = useState(() => companionId ? readWorkSeenAt(companionId) : 0);
  useEffect(() => {
    if (!companionId) return;
    setSeenAt(readWorkSeenAt(companionId));
    const onSeen = (event: Event) => { if ((event as CustomEvent<string>).detail === companionId) setSeenAt(readWorkSeenAt(companionId)); };
    window.addEventListener(SEEN_EVENT, onSeen);
    return () => window.removeEventListener(SEEN_EVENT, onSeen);
  }, [companionId]);
  return seenAt;
}

/** The marker for one companion from the standing-work endpoint. Shares the Tasks tab's query key, so one request serves both. */
export function useCompanionWorkMarker(companionId: string | null | undefined): WorkMarker {
  const { on: incognito } = useIncognitoContext();
  const query = useQuery({ queryKey: ["companion-activity", companionId ?? null], queryFn: () => api.companionActivity(companionId!), enabled: Boolean(companionId) && !incognito, retry: false, refetchOnWindowFocus: true });
  const seenAt = useWorkSeenAt(companionId);
  return companionWorkMarker(query.data?.activity, seenAt);
}

const WORDS: Record<Exclude<WorkMarker, null>, () => string> = {
  "needs-you": () => i18n._({ id: "Needs you", message: "Needs you" }),
  working: () => i18n._({ id: "Working", message: "Working" }),
  done: () => i18n._({ id: "Done", message: "Done" }),
};
const INK: Record<Exclude<WorkMarker, null>, string> = { "needs-you": "var(--status-attention-ink)", working: "var(--muted-foreground)", done: "var(--status-done-ink)" };

/** The avatar with its marker pinned to the corner. Needs you and done open the Tasks tab; working is only a quiet dot. */
export function CompanionWorkAvatar({ companionId, children }: { companionId: string; children: ReactNode }) {
  const marker = useCompanionWorkMarker(companionId);
  const label = useCallback(() => marker ? WORDS[marker]() : "", [marker]);
  return <span className="relative inline-flex shrink-0" data-work={marker ?? undefined}>
    {children}
    {marker === "working" ? <span role="img" aria-label={label()} data-marker="working" className="absolute right-0 bottom-0 size-3 animate-pulse rounded-full border-2 border-background" style={{ backgroundColor: INK.working }} /> : null}
    {marker === "needs-you" || marker === "done" ? <Link to={`/companions/${encodeURIComponent(companionId)}?tab=tasks`} aria-label={label()} data-marker={marker} className="absolute right-0 bottom-0 size-3 rounded-full border-2 border-background" style={{ backgroundColor: INK[marker] }} /> : null}
  </span>;
}
