/** AV7: which project a session's note belongs to. Null for a scratch folder: it has no project to come back to. */
export function projectKeyOf(repo: { kind?: string; path?: string | null; url?: string | null } | null | undefined): string | null {
  if (repo?.kind === "hub_folder" && repo.path) return `hub_folder:${repo.path}`;
  return repo?.url ? `url:${repo.url}` : null;
}
