// W1-C (N2): "New session here" starts a new session with the same folder, branch, mode and level as an existing one. The link carries the session id; the
// choices come from that session and the person's active git connection of the same kind.
import type { CodeSession, CodeTier } from "./codeApi";

/** The link to the new session page prefilled from a session. */
export const newSessionHereHref = (id: string): string => `/apps/code?like=${id}`;

interface ConnectionLike { id: string; kind: "github" | "gitea"; status: string }

/** The starting choices for a new session modeled on `session`. With no session, plain defaults. */
export function startingChoicesFrom(
  session: CodeSession | undefined,
  connections: readonly ConnectionLike[],
): { mode: CodeSession["mode"]; tier: CodeTier | undefined; connectionId: string; fullName: string; baseBranch: string } {
  if (!session) return { mode: "ask", tier: undefined, connectionId: "none", fullName: "", baseBranch: "main" };
  const kind = session.repo.kind;
  if (kind === "github" || kind === "gitea") {
    const match = connections.find((c) => c.kind === kind && c.status === "active");
    if (match) return { mode: session.mode, tier: session.tier, connectionId: match.id, fullName: session.repo.full_name ?? "", baseBranch: session.repo.base_branch };
  }
  return { mode: session.mode, tier: session.tier, connectionId: "none", fullName: "", baseBranch: session.repo.base_branch };
}
