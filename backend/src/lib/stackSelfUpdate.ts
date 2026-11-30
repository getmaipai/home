// STACK-SELFUPDATE-HOME-01: the Stack's own version, read and checked through the Stack API (`/stack/v1/self-update`) for Home's Updates notice.
// Home keeps nothing: the answer is the Stack's, passed on. A Stack that is not configured, does not answer or predates the route reads as null.
import { isStackConfigured } from "@/lib/stackEngine";
import { tryConsume } from "@/lib/rateLimiter";
import { forwardToStack } from "@/lib/stackChoicesForward";

export interface StackSelfUpdateView {
  managed: boolean; managed_reason: string | null; checks_enabled: boolean;
  installed: string; available: string | null; available_since: string | null; last_checked: string | null; previous: string | null;
  run: { state: string; action: string | null; from: string | null; to: string | null; started_at: string | null; message: string | null };
}

export async function readStackSelfUpdate(): Promise<StackSelfUpdateView | null> {
  if (!isStackConfigured()) return null;
  try { return (await forwardToStack("GET", "/stack/v1/self-update")).body as StackSelfUpdateView; } catch { return null; }
}

/** STACK-SELFUPDATE-HOME-02: tells the household once per release that the Stack has a newer one. Reads only (the Stack's own check found it); never applies:
 * the admin presses Update on the Updates page. The repeat key makes it once per release tag, however often this runs. */
export async function noticeStackUpdate(): Promise<"notified" | "none"> {
  const self = await readStackSelfUpdate();
  if (!self || !self.available || self.available === self.installed) return "none";
  const { trigger } = await import("@/lib/notifications");
  await trigger("engines.update_available", { name: "MaiPai Stack", version: self.available }, { repeatKey: `stack-self:${self.available}` });
  return "notified";
}

/** Asks the Stack to look for a new Stack release. The Stack does nothing when its own update checks are off, so Home may call this on its schedule. */
export async function checkStackSelfUpdate(): Promise<StackSelfUpdateView | null> {
  if (!isStackConfigured()) return null;
  try { return (await forwardToStack("POST", "/stack/v1/self-update/check", {})).body as StackSelfUpdateView; } catch { return null; }
}

const STACK_REPO = "getmaipai/stack";
const stackNotes = new Map<string, { notes: string | null; url: string | null }>();

/** The release notes of one Stack release, read from GitHub's public release API once per tag and remembered. Null fields when
 * GitHub does not answer; never throws. Shown on the Updates page next to the Update button. */
export async function stackReleaseNotes(tag: string): Promise<{ notes: string | null; url: string | null }> {
  const known = stackNotes.get(tag);
  if (known) return known;
  if (!tryConsume("updates:github-release-check:stack", { capacity: 5, refillPerSecond: 1 / 3600 })) return { notes: null, url: null };
  try {
    const res = await fetch(`https://api.github.com/repos/${STACK_REPO}/releases/tags/${encodeURIComponent(tag)}`, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return { notes: null, url: null };
    const body = (await res.json()) as { body?: string | null; html_url?: string };
    const value = { notes: body.body?.trim() || null, url: body.html_url ?? null };
    stackNotes.set(tag, value);
    return value;
  } catch { return { notes: null, url: null }; }
}
