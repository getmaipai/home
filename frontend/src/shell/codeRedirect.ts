// Rule 12 step 11 (Owner-approved 2026-12-22): household setting `coding.legacy_redirect`, on by default. While on, old Code links
// (/apps/code, /apps/code/<session>, with its Terminal or Notes tab) land in the chat that holds the session, and the Code entry is hidden
// from the rail, the phone bar and All apps. The Code screens stay; off restores today's behavior exactly.
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export const CODE_REDIRECT_KEY = "coding.legacy_redirect";
export const CODE_PACKAGE = "code";
/** Where a redirect from the list lands: the chat list's Code filter (the workspace conversations). */
export const CODE_FILTER_PATH = "/chat?kind=workspace";

const TABS = ["changes", "files", "activity", "plan", "notes", "terminal", "unattended"] as const;

export type CodeLink = { kind: "list" } | { kind: "keep" } | { kind: "session"; sessionId: string; tab: string | null };

/** What an old Code URL means. `/apps/code?conversation=` is the new-session page a chat opens, so it stays a Code screen. */
export function codeLinkOf(pathname: string, search: string): CodeLink {
  const params = new URLSearchParams(search);
  const parts = pathname.replace(/\/+$/, "").split("/").filter(Boolean).slice(2);
  if (parts.length === 0) return params.has("conversation") ? { kind: "keep" } : { kind: "list" };
  const id = parts[0]!;
  if (!/^csess-[a-z0-9]+$/.test(id)) return { kind: "list" };
  const wanted = parts[1] ?? params.get("tab") ?? "";
  const tab = (TABS as readonly string[]).includes(wanted) ? wanted : null;
  return { kind: "session", sessionId: id, tab };
}

/** The chat URL for an old link. `conversationId` is null when the hub does not know the session: the Code filter is the safe landing. */
export function codeRedirectPath(link: Exclude<CodeLink, { kind: "keep" }>, conversationId: string | null): string {
  if (link.kind === "list" || !conversationId) return CODE_FILTER_PATH;
  return `/chat?conversation=${encodeURIComponent(conversationId)}${link.tab ? `&tab=code-${link.tab}` : ""}`;
}

/** One rule for every nav surface: hide the Code package row while the redirect is on. */
export const codeRowHidden = (redirectOn: boolean, pkg: string): boolean => redirectOn && pkg === CODE_PACKAGE;

/** The household value. Default on: only an explicit false turns it off, so a failed or `{}` read keeps the default. `ready` is false only while the first read is in flight. */
export function useCodeRedirectSetting(enabled = true): { on: boolean; ready: boolean } {
  const query = useQuery({ queryKey: ["settings-values", "household"], queryFn: () => api.settingsValues("household"), enabled, retry: false });
  const found = Array.isArray(query.data) ? query.data.find((value) => value.key === CODE_REDIRECT_KEY)?.value : undefined;
  return { on: found !== false, ready: !enabled || !query.isPending };
}
