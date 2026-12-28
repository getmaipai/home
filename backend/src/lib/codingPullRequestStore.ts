// CODE-PR-04 (docs/design/code-pr-ci-loop-2026-12-25.md 3.1 and 3.6): the one stored pull request for Code sessions and worktrees (table `coding_pull_requests`, spec
// `coding-pull-request`). Owner only: every function reads and writes the signed-in person's own rows. `requirePullRequestAccess` is the one gate in front of everything
// that touches a git host for a pull request: Code admission, then the adult band (a teen with a Code grant and a child are refused here, before any host call). Ownership of
// the session or worktree is checked by the caller that names it. No token is ever stored here; the connection holds it.
import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { codingPullRequests } from "@/db/schema";
import { audienceBand, isMinorBand } from "@/lib/audience";
import { CodingSessionError, requireCodingAccess } from "@/lib/codingSessions";
import { nextHlc } from "@/lib/hlc";
import { newCodingPullRequestId } from "@/lib/id";
import type { PersonRow } from "@/types";
import type { PullRequestRow } from "@/lib/codingPullRequestWire";

import { legacyPullRequestFor } from "@/lib/codingPullRequestWire";
export { pullRequestWire, pullRequestWireForSession, type PullRequestRow, type PullRequestWire } from "@/lib/codingPullRequestWire";

const PROVENANCE = "Opened from Home";

/** Code admission, then adults only (design 3.6). Runs before any read of the table and before any host call. */
export function requirePullRequestAccess(person: PersonRow): void {
  requireCodingAccess(person);
  if (isMinorBand(audienceBand(person))) throw new CodingSessionError("not_allowed", "Pull requests and checks are for adults for now. Ask an admin about Coding access if you think this is a mistake.");
}

export interface PullRequestInput {
  sessionId?: string | null; worktreeId?: string | null; connectionId: string; hostKind: "github" | "gitea"; number: number; url: string; draft: boolean;
  state?: "open" | "merged" | "closed"; headSha?: string | null; checks?: PullRequestRow["checks"]; checkedAt?: string | null; fixAttempts?: number;
}

/** One pull request by id, or null when it is not this person's. */
export function getPullRequest(person: PersonRow, id: string): PullRequestRow | null {
  requirePullRequestAccess(person);
  return db.select().from(codingPullRequests).where(and(eq(codingPullRequests.id, id), eq(codingPullRequests.personId, person.id))).get() ?? null;
}

/** The newest pull request of a worktree's branch that is still open: asking to open another returns this one. */
export function pullRequestForWorktree(person: PersonRow, worktreeId: string): PullRequestRow | null {
  requirePullRequestAccess(person);
  return db.select().from(codingPullRequests).where(and(eq(codingPullRequests.personId, person.id), eq(codingPullRequests.worktreeId, worktreeId), eq(codingPullRequests.state, "open")))
    .orderBy(desc(codingPullRequests.createdAt), desc(codingPullRequests.id)).limit(1).get() ?? null;
}

/** The newest pull request of a session (any state: one pull request per session keeps showing, as before). */
export function pullRequestForSession(person: PersonRow, sessionId: string): PullRequestRow | null {
  requirePullRequestAccess(person);
  return db.select().from(codingPullRequests).where(and(eq(codingPullRequests.personId, person.id), eq(codingPullRequests.sessionId, sessionId)))
    .orderBy(desc(codingPullRequests.createdAt), desc(codingPullRequests.id)).limit(1).get() ?? legacyPullRequestFor(person.id, sessionId);
}

/** This person's open pull requests, oldest first (the checks watcher's list). */
export function listOpenPullRequests(person: PersonRow): PullRequestRow[] {
  requirePullRequestAccess(person);
  return db.select().from(codingPullRequests).where(and(eq(codingPullRequests.personId, person.id), eq(codingPullRequests.state, "open"))).orderBy(asc(codingPullRequests.createdAt), asc(codingPullRequests.id)).all();
}

/** Inserts the pull request, or updates the person's row with the same address in place. Fields left out keep their stored value. */
export function upsertPullRequest(person: PersonRow, input: PullRequestInput): PullRequestRow {
  requirePullRequestAccess(person);
  const at = new Date().toISOString();
  const existing = db.select().from(codingPullRequests).where(and(eq(codingPullRequests.personId, person.id), eq(codingPullRequests.url, input.url))).get();
  if (existing) {
    return db.update(codingPullRequests).set({
      number: input.number, draft: input.draft, connectionId: input.connectionId, hostKind: input.hostKind,
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}), ...(input.worktreeId !== undefined ? { worktreeId: input.worktreeId } : {}),
      ...(input.state ? { state: input.state } : {}), ...(input.headSha !== undefined ? { headSha: input.headSha } : {}), ...(input.checks ? { checks: input.checks } : {}),
      ...(input.checkedAt !== undefined ? { checkedAt: input.checkedAt } : {}), ...(input.fixAttempts !== undefined ? { fixAttempts: input.fixAttempts } : {}), updatedAt: at, hlc: nextHlc(),
    }).where(eq(codingPullRequests.id, existing.id)).returning().get();
  }
  return db.insert(codingPullRequests).values({
    id: newCodingPullRequestId(), personId: person.id, sessionId: input.sessionId ?? null, worktreeId: input.worktreeId ?? null, connectionId: input.connectionId, hostKind: input.hostKind,
    number: input.number, url: input.url, draft: input.draft, state: input.state ?? "open", headSha: input.headSha ?? null, checks: input.checks ?? { state: "none", items: [] },
    checkedAt: input.checkedAt ?? null, fixAttempts: input.fixAttempts ?? 0, createdAt: at, provenance: PROVENANCE, hlc: nextHlc(), updatedAt: at,
  }).returning().get();
}
