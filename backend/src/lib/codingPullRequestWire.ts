// CODE-PR-04: the session's `pull_request` wire field, read from the stored pull request (lib/codingPullRequestStore.ts). Kept apart from the store so the session wire can
// read it without a module cycle. `url`, `number` and `draft` are always there; `state` and `checks` appear once the host has been read for it (spec coding-session.pull_request).
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { codingPullRequests, codingSessions } from "@/db/schema";

export type PullRequestRow = typeof codingPullRequests.$inferSelect;
export interface PullRequestWire {
  url: string; number: number; draft: boolean;
  state?: "open" | "merged" | "closed";
  checks?: { state: "none" | "pending" | "passing" | "failing" | "unknown"; items: { name: string; state: "pending" | "passing" | "failing" | "skipped" | "unknown"; link?: string }[]; checked_at?: string };
}

export function pullRequestWire(row: PullRequestRow): PullRequestWire {
  const wire: PullRequestWire = { url: row.url, number: row.number, draft: row.draft };
  if (row.checkedAt) { wire.state = row.state; wire.checks = { ...row.checks, checked_at: row.checkedAt }; }
  return wire;
}

/** Migration 0306 gives one row per person and address to the newest session that held it; an older session of the same person keeps the address in its old column and reads the same row
 *  through it. Only the person's own rows, never another person's. */
export function legacyPullRequestFor(personId: string, sessionId: string): PullRequestRow | null {
  const old = db.select({ pr: codingSessions.pullRequest }).from(codingSessions).where(and(eq(codingSessions.id, sessionId), eq(codingSessions.personId, personId))).get()?.pr;
  if (!old?.url) return null;
  return db.select().from(codingPullRequests).where(and(eq(codingPullRequests.personId, personId), eq(codingPullRequests.url, old.url))).get() ?? null;
}

/** The newest pull request stored for a session (its own, or its worktree's), or null. No access check: the session wire is already the owner's. */
export function pullRequestWireForSession(personId: string, sessionId: string): PullRequestWire | null {
  const row = db.select().from(codingPullRequests).where(and(eq(codingPullRequests.personId, personId), eq(codingPullRequests.sessionId, sessionId))).orderBy(desc(codingPullRequests.createdAt), desc(codingPullRequests.id)).limit(1).get() ?? legacyPullRequestFor(personId, sessionId);
  return row ? pullRequestWire(row) : null;
}
