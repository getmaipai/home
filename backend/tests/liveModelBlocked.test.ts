import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("an inherited engine URL is blocked unless the child declares a bench", () => {
  const dir = mkdtempSync(join(tmpdir(), "maipai-live-model-test-"));
  const stub = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("canary") });
  const url = `http://127.0.0.1:${stub.port}`;
  const childFile = join(dir, "canary.test.ts");
  writeFileSync(childFile, `import { test, expect } from "bun:test"; test("canary", async () => { expect(process.env.MAIPAI_LLAMA_SERVER_URL).toBe(process.env.MAIPAI_BENCH === "1" ? ${JSON.stringify(url)} : undefined); if (process.env.MAIPAI_BENCH === "1") { const stub = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("canary") }); try { const response = await fetch("http://127.0.0.1:" + stub.port); expect(await response.text()).toBe("canary"); } finally { stub.stop(); } } else { try { await fetch(${JSON.stringify(url)}); throw new Error("fetch unexpectedly succeeded"); } catch (error) { expect(String(error)).toContain("set MAIPAI_BENCH=1 to declare a bench"); } } });`);
  try {
    const run = (bench: boolean) => spawnSync("bun", ["test", "--preload", "./tests/preload.ts", childFile], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, MAIPAI_LLAMA_SERVER_URL: url, MAIPAI_BENCH: bench ? "1" : "", MAIPAI_DATA_DIR: dir },
    });
    const ordinary = run(false);
    expect(ordinary.status).toBe(0);
    expect(ordinary.stdout + ordinary.stderr).not.toContain("error: expect");
    const bench = run(true);
    expect(bench.status).toBe(0);
    expect(bench.stdout + bench.stderr).toContain("1 pass");
  } finally {
    stub.stop();
  }
});
