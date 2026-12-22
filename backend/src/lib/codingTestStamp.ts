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

export function summarizeTestOutput(output: string): string {
  const lines = output.split("\n").map((line) => line.trim());
  const counts = /\d+\s*(pass|passed|fail|failed)/i;

  let summary = "";
  for (const line of lines) {
    if (line.length === 0) continue;
    if (counts.test(line)) summary = line;
  }
  if (summary.length === 0) {
    for (const line of lines) {
      if (line.length > 0) summary = line;
    }
  }

  return summary.slice(0, 200);
}