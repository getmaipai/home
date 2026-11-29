// Pure save decision for the workspace store (WORKSPACE-STORE-01 slice).
// Implements docs/design/workspace-rules-2026-11-28.md (WS1 to WS4):
// Rule 0 (WS1): a child or teen age band never gets a write grant in shared space.
// WS1: writes inside the session's own workspace always go through.
// WS1: a shared folder is read-only without a live grant for this session and folder.
// WS3: a version change since the session read the file keeps both copies, never overwrites.
// WS4: undo: only the authoring session may undo, and never over a newer edit by anyone.
// Pure functions only: no imports beyond the pure audience helpers, no I/O, no clock, no database. Wired to nothing yet.

import { isMinorBand } from "@/lib/audience";

export type SaveRequest = {
  sessionId: string;
  folderId: string;
  ownWorkspace: boolean;
  ageBand: "child" | "teen" | "adult";
  grants: Array<{ sessionId: string; folderId: string; revoked: boolean; expired: boolean }>;
  startingVersion: string | null;
  currentVersion: string | null;
};

export type UndoRequest = {
  sessionId: string;
  change: { sessionId: string; path: string; resultVersion: string };
  currentVersion: string | null;
};

export type SaveDecision =
  | { kind: "write" }
  | { kind: "keep-both"; reason: "version-changed" }
  | { kind: "deny"; reason: "read-only" | "age-band" };

export type UndoDecision =
  | { kind: "undo" }
  | { kind: "deny"; reason: "not-your-change" | "newer-edit" };

export function decideSave(req: SaveRequest): SaveDecision {
  // WS1: own workspace writes always land; no version clash is possible in a private workspace.
  if (req.ownWorkspace) return { kind: "write" };
  // Rule 0 (WS1): child and teen contexts are read-only regardless of any grant record.
  if (isMinorBand(req.ageBand)) {
    return { kind: "deny", reason: "age-band" };
  }
  // WS1: a live grant must match this session and this folder, and not be revoked or expired.
  const hasLiveGrant = req.grants.some(
    (g) => g.sessionId === req.sessionId && g.folderId === req.folderId && !g.revoked && !g.expired,
  );
  if (!hasLiveGrant) return { kind: "deny", reason: "read-only" };
  // WS3: if the file changed (or vanished, or appeared) since the session read it, keep both.
  if (req.startingVersion !== req.currentVersion) {
    return { kind: "keep-both", reason: "version-changed" };
  }
  return { kind: "write" };
}

export function decideUndo(req: UndoRequest): UndoDecision {
  if (req.change.sessionId !== req.sessionId) {
    return { kind: "deny", reason: "not-your-change" };
  }
  if (req.currentVersion !== req.change.resultVersion) {
    return { kind: "deny", reason: "newer-edit" };
  }
  return { kind: "undo" };
}
