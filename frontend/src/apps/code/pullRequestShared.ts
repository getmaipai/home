// CODE-PR-06: the two small rules the Changes tab and the worktree row share for a pull request: which address may become a link, and the state word.
import { i18n } from "@lingui/core";

export type PullRequestLike = { url: string; number: number; draft: boolean; state?: string };

/** Only an https address becomes a link; anything else (http, javascript:, a malformed value) is shown as text. */
export const safeHttps = (value: string | undefined): string | null => {
  if (!value) return null;
  try { return new URL(value).protocol === "https:" ? value : null; } catch { return null; }
};

export const stateWord = (pr: PullRequestLike): string =>
  pr.state === "merged" ? i18n._({ id: "Merged", message: "Merged" }) : pr.state === "closed" ? i18n._({ id: "Closed", message: "Closed" })
    : pr.draft ? i18n._({ id: "Draft", message: "Draft" }) : i18n._({ id: "Open", message: "Open" });
