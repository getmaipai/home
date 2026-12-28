// How a project's own tests are run. No imports: the computer's helper uses it too.
export function testCommandFor(files: Record<string, string>): string[] | null {
  const raw = files["package.json"];
  if (typeof raw !== "string") return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== "object") return null;

  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (scripts === null || typeof scripts !== "object") return null;

  const testScript = (scripts as Record<string, unknown>).test;
  if (typeof testScript !== "string") return null;

  const trimmed = testScript.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.includes("no test specified")) return null;

  return ["bun", "run", "test"];
}
