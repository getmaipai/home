/** FILES-READ-01: the per-person exclusion list the reader never opens. A
 * folder rule covers the folder itself and everything below it by whole path
 * segments, case-insensitively; a pattern rule is a `*` / `?` glob matched
 * against the file name and the full path. A file whose folder cannot be
 * resolved fails closed: any folder rule excludes it. */

export interface FileExclusions {
  folders: string[];
  patterns: string[];
}

/** Normalize a folder rule to an absolute path: add the missing leading slash. */
function folderRule(folder: string): string {
  const trimmed = folder.trim();
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** True when `path` is the folder itself or below it, on whole segments, case-insensitively. */
function underFolder(path: string, folder: string): boolean {
  const p = path.toLowerCase();
  const f = folderRule(folder).toLowerCase();
  return p === f || p.startsWith(`${f}/`);
}

/** Compile one `*` / `?` glob into an anchored, case-insensitive regex; every other regex character is escaped. */
function globToRegExp(pattern: string): RegExp {
  const source = pattern
    .split("")
    .map((ch) => (ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${source}$`, "i");
}

/** True when the file's name, or its full path when it has one, matches any pattern. */
export function matchesFilePatterns(file: { name: string; path: string | null }, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => {
    const re = globToRegExp(pattern);
    return re.test(file.name) || (file.path !== null && re.test(file.path));
  });
}

export function isExcluded(file: { name: string; path: string | null }, ex: FileExclusions): boolean {
  const path = file.path;
  if (path === null) {
    // Fail closed: an unresolvable folder is excluded whenever any folder rule exists.
    return ex.folders.length > 0;
  }
  if (ex.folders.some((folder) => underFolder(path, folder))) return true;
  return matchesFilePatterns(file, ex.patterns);
}
