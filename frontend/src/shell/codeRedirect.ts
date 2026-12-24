// Rule 12 step 11 (Owner-approved 2026-12-22), CODE-08 step 7: household setting `coding.legacy_redirect` has three values. `redirect` (the default):
// old Code links (/apps/code, /apps/code/<session>, with its Terminal or Notes tab) land in the chat that holds the session. `moved_page`: one plain
// page says Code moved and links to the Code filter; no session lookup. `off`: the old Code screens, as before. Outside `off` the Code entry is hidden
// from the rail, the phone bar and All apps. An older stored boolean reads true as redirect and false as off; anything else reads as redirect.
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

export type CodeRedirectMode = "redirect" | "moved_page" | "off";

/** The mode a stored value means (the same mapping as the hub's `normalizeCodeRedirect`). Unknown is `redirect`, never `off`. */
export function codeRedirectMode(value: unknown): CodeRedirectMode {
  if (value === false) return "off";
  return value === "moved_page" || value === "off" ? value : "redirect";
}

/** One rule for every nav surface: hide the Code package row while the redirect or the moved page is in force (`redirectOn`). */
export const codeRowHidden = (redirectOn: boolean, pkg: string): boolean => redirectOn && pkg === CODE_PACKAGE;

/** The household value. Default `redirect`: a failed or `{}` read keeps it. `on` is true for `redirect` and `moved_page` (Code is gone from the nav); `ready` is false only while the first read is in flight. */
export function useCodeRedirectSetting(enabled = true): { mode: CodeRedirectMode; on: boolean; ready: boolean } {
  const query = useQuery({ queryKey: ["settings-values", "household"], queryFn: () => api.settingsValues("household"), enabled, retry: false });
  const found = Array.isArray(query.data) ? query.data.find((value) => value.key === CODE_REDIRECT_KEY)?.value : undefined;
  const mode = codeRedirectMode(found);
  return { mode, on: mode !== "off", ready: !enabled || !query.isPending };
}
