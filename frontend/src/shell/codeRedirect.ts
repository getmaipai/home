// Rule 12 step 11 (Owner-approved 2026-12-22), CODE-08 step 7 and CODE-09: household setting `coding.legacy_redirect` has four values; the table of every address is `codeAddressAction`.
// `filtered_view` (CODE-09): Code is back in the rail and /apps/code is the list of the chat list's Code filter; a row and an old session address open the chat.
// `redirect` (the default): old Code links (/apps/code, /apps/code/<session>, with its Terminal or Notes tab) land in the chat that holds the session. `moved_page`: one plain
// page says Code moved and links to the Code filter; no session lookup. `off`: the old Code screens, as before. `redirect` and `moved_page` hide the Code entry from the rail, the
// phone bar and All apps. An older stored boolean reads true as redirect and false as off; anything else reads as redirect.
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export const CODE_REDIRECT_KEY = "coding.legacy_redirect";
export const CODE_PACKAGE = "code";
/** Where a redirect from the list lands: the chat list's Code filter (the workspace conversations). */
export const CODE_FILTER_PATH = "/chat?kind=workspace";

const TABS = ["changes", "files", "activity", "plan", "notes", "terminal", "unattended"] as const;

export type CodeLink = { kind: "list" } | { kind: "keep"; conversationId: string } | { kind: "session"; sessionId: string; tab: string | null };

/** What an old Code URL means. `/apps/code?conversation=` is the new-session page a chat opens (see `codeAddressAction` for what it does as an address). */
export function codeLinkOf(pathname: string, search: string): CodeLink {
  const params = new URLSearchParams(search);
  const parts = pathname.replace(/\/+$/, "").split("/").filter(Boolean).slice(2);
  if (parts.length === 0) return params.has("conversation") ? { kind: "keep", conversationId: params.get("conversation") ?? "" } : { kind: "list" };
  const id = parts[0]!;
  if (!/^csess-[a-z0-9]+$/.test(id)) return { kind: "list" };
  const wanted = parts[1] ?? params.get("tab") ?? "";
  const tab = (TABS as readonly string[]).includes(wanted) ? wanted : null;
  return { kind: "session", sessionId: id, tab };
}

/** The chat URL for an old link. `conversationId` is null when the hub does not know the session: the Code filter is the safe landing. */
export function codeRedirectPath(link: CodeLink, conversationId: string | null): string {
  if (link.kind === "keep") return `/chat?conversation=${encodeURIComponent(link.conversationId)}`;
  if (link.kind === "list" || !conversationId) return CODE_FILTER_PATH;
  return `/chat?conversation=${encodeURIComponent(conversationId)}${link.tab ? `&tab=code-${link.tab}` : ""}`;
}

export type CodeRedirectMode = "redirect" | "moved_page" | "filtered_view" | "off";

/** The mode a stored value means (the same mapping as the hub's `normalizeCodeRedirect`). Unknown is `redirect`, never `off`. */
export function codeRedirectMode(value: unknown): CodeRedirectMode {
  if (value === false) return "off";
  return value === "moved_page" || value === "filtered_view" || value === "off" ? value : "redirect";
}

/** CODE-09 (C32): the rail row, the phone bar and All apps hide Code for `redirect` and `moved_page`, and show it for `filtered_view` and `off`. A predicate on the value, not a mode proxy. */
export const codeRailHidden = (mode: CodeRedirectMode): boolean => mode === "redirect" || mode === "moved_page";

/** What an address does under each value (the one table in the CODE-09 note; CodeRoute only carries it out). `screen` is the Code screen the route draws: the old one for `off`, the filtered list for
 *  `filtered_view`. `?conversation=` as an address (a bookmark, a link) follows the table: the old screen for `redirect` and `off`, the moved page for `moved_page`, that chat for `filtered_view`.
 *  The app's own jump from a chat to its start-workspace form (`inApp`, carried in the history state, never in a URL) always draws the screen, or the form would be unreachable. */
export type CodeAddressAction = "screen" | "moved_page" | "to_filter" | "to_chat";
export function codeAddressAction(mode: CodeRedirectMode, link: CodeLink, inApp = false): CodeAddressAction {
  if (mode === "off") return "screen";
  if (link.kind === "keep" && inApp) return "screen";
  if (mode === "moved_page") return "moved_page";
  if (link.kind === "keep") return mode === "filtered_view" ? "to_chat" : "screen";
  if (link.kind === "list") return mode === "filtered_view" ? "screen" : "to_filter";
  return "to_chat";
}

/** One rule for every nav surface: hide the Code package row while the value hides it (`railHidden`, see `codeRailHidden`). */
export const codeRowHidden = (railHidden: boolean, pkg: string): boolean => railHidden && pkg === CODE_PACKAGE;

/** The household value. Default `redirect`: a failed or `{}` read keeps it. `railHidden` is true for `redirect` and `moved_page` (Code is gone from the nav); `ready` is false only while the first read is in flight. */
export function useCodeRedirectSetting(enabled = true): { mode: CodeRedirectMode; railHidden: boolean; ready: boolean } {
  const query = useQuery({ queryKey: ["settings-values", "household"], queryFn: () => api.settingsValues("household"), enabled, retry: false });
  const found = Array.isArray(query.data) ? query.data.find((value) => value.key === CODE_REDIRECT_KEY)?.value : undefined;
  const mode = codeRedirectMode(found);
  return { mode, railHidden: codeRailHidden(mode), ready: !enabled || !query.isPending };
}
