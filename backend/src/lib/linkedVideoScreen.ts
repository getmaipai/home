// YT-ACCOUNT-01, YT-SYNC-01: the rows of the Videos app's Account tab. It lives outside lib/media because no playback
// module may reach the account link.
import { mayHaveExternalCredential } from "@/lib/codingAccounts";
import { pendingYouTubeLink, youtubeAccountStatus } from "@/lib/youtubeAccount";
import { youtubeSyncStatus } from "@/lib/youtubeSync";
import type { PersonRow } from "@/types";

const LIST_NAMES: Record<string, string> = { subscriptions: "Channels you follow there", watch_later: "Watch Later", liked: "Liked videos", playlists: "Your playlists" };
const CHANGE_NAMES: Record<string, string> = { subscribe: "Follow a channel", unsubscribe: "Stop following a channel", like: "Like a video", unlike: "Remove a like", watch_later_add: "Add to Watch Later", watch_later_remove: "Remove from Watch Later" };

/** The Account tab. Each list on the page shows only in its state; a person who may not link an account gets no rows at all. */
export function accountRows(person: PersonRow, scope: string) {
  if (!mayHaveExternalCredential(person)) return [];
  const { status } = youtubeAccountStatus(person.id);
  const code = pendingYouTubeLink(person.id);
  if (scope === "youtube-account-link") {
    if (status === "active" || code) return [];
    return status === "expired"
      ? [{ id: "link", label: "Link my account again", state: "The link stopped working. Link it again to keep your lists up to date." }]
      : [{ id: "link", label: "Link my account", state: "Bring your channels, likes, Watch Later and playlists into Home." }];
  }
  if (scope === "youtube-account-code") {
    return status !== "active" && code ? [{ id: "code", label: `Code: ${code.user_code}`, state: `Go to ${code.verification_url} and type the code. Then press the button here.` }] : [];
  }
  if (status === "not_linked") return [];
  if (scope === "youtube-account-unlink") return [{ id: "unlink", label: "Unlink my account", state: "Home forgets the link. Videos already brought in stay." }];
  if (status !== "active") return [];
  const sync = youtubeSyncStatus(person);
  if (scope === "youtube-account-sync") {
    return [{ id: "sync", label: "Your account is linked", state: sync.last_result ? `Last checked ${new Date(sync.last_result).toLocaleString("en-US")}.` : "Not checked yet." }];
  }
  if (scope === "youtube-account-lists") {
    return sync.completeness.filter((row) => LIST_NAMES[row.list]).map((row) => ({ id: row.list, label: LIST_NAMES[row.list]!, state: row.error ?? (row.complete ? "Up to date." : "Only part of this list came back, so nothing was removed. Try again later.") }));
  }
  if (scope === "youtube-account-changes") {
    return sync.pushes.filter((push) => push.status !== "sent").map((push) => ({ id: push.id, label: CHANGE_NAMES[push.action] ?? "Change", state: push.status === "pending" ? `Waiting to be sent. ${push.error ?? ""}`.trim() : `Not sent. ${push.error ?? "Try it again."}` }));
  }
  return [];
}
