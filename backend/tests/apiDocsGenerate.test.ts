import { expect, test } from "bun:test";

test("API docs generation loads the route graph in a fresh process", async () => {
  const child = Bun.spawn(["bun", "run", "scripts/gen-api-docs.ts"], {
    cwd: import.meta.dir + "/..",
    stdout: "pipe",
    stderr: "pipe",
  });
  const timeout = setTimeout(() => child.kill(), 60_000);
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(exitCode, `${stdout}\n${stderr}`).toBe(0);
    expect(stdout).toContain("Wrote the OpenAPI document");
  } finally {
    clearTimeout(timeout);
  }
}, 65_000);
