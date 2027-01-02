const KEY = "maipai.shell.palette";

export type ShellCacheValue = { look: string; dark: boolean; mode?: "system" | "light" | "dark" } | null;

export function readShellCache(): ShellCacheValue {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof parsed.look === "string" &&
      typeof parsed.dark === "boolean" &&
      (parsed.mode === undefined || parsed.mode === "system" || parsed.mode === "light" || parsed.mode === "dark")
    ) {
      return { look: parsed.look, dark: parsed.dark, ...(parsed.mode === undefined ? {} : { mode: parsed.mode }) };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeShellCache(v: { look: string; dark: boolean; mode?: "system" | "light" | "dark" }): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // Storage blocked (private window, etc.) - silently skip.
  }
}
