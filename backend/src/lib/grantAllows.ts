// Shared hand-off grant predicate: does a grant cover this tool/action right now?

export function grantAllows(
  grant: { tools: readonly string[]; actions: readonly string[]; expiresAt: string; revoked: boolean } | null,
  tool: string,
  action: string,
  now: number,
): boolean {
  if (grant === null) return false;
  if (grant.revoked) return false;
  const expiresAt = Date.parse(grant.expiresAt);
  if (Number.isNaN(expiresAt)) return false;
  if (!(expiresAt > now)) return false;
  if (!grant.tools.includes(tool)) return false;
  if (!grant.actions.includes(action)) return false;
  return true;
}