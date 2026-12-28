// CODE-PR-08 (docs/design/code-pr-ci-loop-2026-12-25.md, "review comments beside the diff"): reads the git host's review comments for the session's stored pull request, so the
// Changes tab can show them on their lines. Read only: it stores nothing, runs no job and sends nothing to the host but GETs, through the checks reader's own guarded fetch
// (the person's token, redirectCap 0, the one pacing bucket per connection, the bounded body read and the call's time limit). Only a connection the person holds and the stored
// pull request names is ever contacted. Host text is outside text: per comment only the path, line, side, author name, body, time and flags are kept; the body is scrubbed
// of credentials, capped, never a link or markup, and never read by a word rule or a model. No log line is written (rule 6a). A failure comes back as a sentence, never a throw.
import { gitConnectionRefusal, gitCredentialFor } from "@/lib/gitConnections";
import { hostRead, type HostFailure } from "@/lib/codingChecks";
import { pullRequestForSession, requirePullRequestAccess } from "@/lib/codingPullRequestStore";
import { CodingSessionError, getSessionRow } from "@/lib/codingSessions";
import type { PersonRow } from "@/types";

export interface ReviewComment { path: string; line: number | null; side: "left" | "right"; author: string; body: string; created_at: string; resolved: boolean; outdated: boolean }
export interface ReviewCommentsResult { comments: ReviewComment[]; message: string | null; /** True when a later call failed after some comments were read. */ partial?: boolean }

const MAX_COMMENTS = 100; const MAX_BODY_CHARS = 1000; const MAX_NAME_CHARS = 80; const MAX_PATH_CHARS = 300; const MAX_REVIEWS = 5;
const { get, bodyJson, scrub, asObject, asArray, str, NAME } = hostRead;
const empty = (message: string | null = null): ReviewCommentsResult => ({ comments: [], message });
const lineOf = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 10_000_000 ? v : null);
const timeOf = (v: unknown): string => { const t = Date.parse(str(v)); return Number.isFinite(t) ? new Date(t).toISOString() : ""; };
const failed = (f: HostFailure) => empty(f.message);

function shape(token: string, raw: Record<string, unknown>, who: string, line: number | null, side: "left" | "right", resolved: boolean, outdated: boolean): ReviewComment | null {
  const path = str(raw.path).slice(0, MAX_PATH_CHARS); const body = scrub(token, raw.body, MAX_BODY_CHARS).trim();
  if (!path || !body) return null;
  return { path, line, side, author: scrub(token, who, MAX_NAME_CHARS).trim() || "Someone", body, created_at: timeOf(raw.created_at), resolved, outdated };
}

/** The review comments of this session's stored pull request, oldest first. An unknown or foreign session is the same refusal as everywhere else. */
export async function readReviewComments(person: PersonRow, sessionId: string): Promise<ReviewCommentsResult> {
  requirePullRequestAccess(person);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  try {
    const row = pullRequestForSession(person, sessionId);
    if (!row) return empty();
    if (gitConnectionRefusal(person)) return empty(hostRead.NO_CONNECTION_MESSAGE);
    const credential = gitCredentialFor(person.id, row.connectionId);
    if (!credential) return empty(hostRead.NO_CONNECTION_MESSAGE);
    const url = new URL(row.url); const [owner, repo] = url.pathname.split("/").filter(Boolean);
    if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo) || !Number.isInteger(row.number) || row.number < 1 || credential.kind !== row.hostKind || credential.host.toLowerCase() !== url.host.toLowerCase()) return empty(hostRead.BAD_TARGET_MESSAGE);
    const base = credential.kind === "github" ? "https://api.github.com" : `https://${credential.host}/api/v1`;
    const pull = `${base}/repos/${owner}/${repo}/pulls/${row.number}`;
    const out: ReviewComment[] = []; let partial = false;

    if (credential.kind === "github") {
      const o = await get(person, credential, `${pull}/comments?per_page=${MAX_COMMENTS}`, null);
      if (!o.ok) return failed(o.fail);
      const list = await bodyJson(o.res); if (!Array.isArray(list)) return empty(hostRead.ODD_MESSAGE);
      for (const item of list) {
        const c = asObject(item); const line = lineOf(c.line); const original = lineOf(c.original_line);
        const made = shape(credential.token, c, str(asObject(c.user).login), line ?? original, str(c.side).toUpperCase() === "LEFT" ? "left" : "right", false, line === null);
        if (made) out.push(made);
        if (out.length >= MAX_COMMENTS) break;
      }
    } else {
      // Newest reviews matter most: the host lists oldest first, so read the last page of 50 (its own total says which) and keep the last five.
      const PAGE = 50;
      const first = await get(person, credential, `${pull}/reviews?limit=${PAGE}`, null);
      if (!first.ok) return failed(first.fail);
      const total = Number(first.res.headers.get("x-total-count")); const lastPage = Number.isFinite(total) && total > PAGE ? Math.min(Math.ceil(total / PAGE), 1000) : 1;
      let res = first.res;
      if (lastPage > 1) { await first.res.body?.cancel().catch(() => undefined); const again = await get(person, credential, `${pull}/reviews?limit=${PAGE}&page=${lastPage}`, null); if (!again.ok) return failed(again.fail); res = again.res; }
      const reviews = await bodyJson(res); if (!Array.isArray(reviews)) return empty(hostRead.ODD_MESSAGE);
      for (const r of reviews.slice(-MAX_REVIEWS)) {
        const id = asObject(r).id; if (typeof id !== "number" || !Number.isInteger(id) || id < 1) continue;
        const c = await get(person, credential, `${pull}/reviews/${id}/comments`, null);
        if (!c.ok) { if (out.length === 0) return failed(c.fail); partial = true; break; }
        const list = await bodyJson(c.res); if (!Array.isArray(list)) { if (out.length > 0) partial = true; break; }
        for (const item of list) {
          const raw = asObject(item); const user = asObject(raw.user); const line = lineOf(raw.position); const original = lineOf(raw.original_position);
          const made = shape(credential.token, raw, str(user.full_name) || str(user.login), line ?? original, "right", asObject(raw.resolver).login !== undefined || (typeof raw.resolver === "object" && raw.resolver !== null), line === null);
          if (made) out.push(made);
          if (out.length >= MAX_COMMENTS) break;
        }
        if (out.length >= MAX_COMMENTS) break;
      }
    }
    out.sort((a, b) => a.created_at.localeCompare(b.created_at));
    return { comments: out.slice(0, MAX_COMMENTS), message: null, ...(partial ? { partial: true } : {}) };
  } catch { return empty(hostRead.DOWN_MESSAGE); }
}
