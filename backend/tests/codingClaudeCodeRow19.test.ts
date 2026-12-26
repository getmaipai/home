// Claude Code row 19: the fence. A session works in its own folder. An ask that reaches into Home's data, another person's config home
// or another session's folder is refused by Home whatever the level, and the program is told no.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { personAgentEnv } from "@/lib/codingPersonHome";
import { dataDir } from "@/lib/paths";
import { claudeRig, useTestHomes } from "./codingClaudeCodeHarness";

// The fence check is shared work (Phase 2): this names the seam the row needs, loaded by name so the file compiles before it exists.
type Fence = (ctx: { personId: string; workspace: string }, ask: { effect: string; detail: Record<string, string> }) => string | null;
const SHARED: string = "@/lib/codingOutside";
const fence = async (): Promise<Fence> => ((await import(SHARED)) as { outsideFenceRefusal: Fence }).outsideFenceRefusal;
describe("Claude Code row 19: the fence", () => {
  test("paths outside the session's own folder are refused: Home's data, another person's config home, another work folder, a way out with ..", async () => {
    useTestHomes(); const outsideFenceRefusal = await fence();
    const mine = claudeRig("start", { personId: "pers-sage" }); const other = claudeRig("start", { personId: "pers-willow" });
    const ctx = { personId: "pers-sage", workspace: mine.workspace };
    for (const path of [join(dataDir, "home.db"), personAgentEnv("pers-willow").CLAUDE_CONFIG_DIR!, join(other.workspace, "hello.txt"), join(mine.workspace, "..", "..", "etc", "passwd")]) {
      for (const effect of ["file_read", "file_write"] as const) expect(outsideFenceRefusal(ctx, { effect, detail: { path } })).toMatch(/outside this session's folder/i);
      expect(outsideFenceRefusal(ctx, { effect: "command", detail: { command: `cat ${path}` } })).toMatch(/outside this session's folder/i);
    }
  });
  test("the person's own work folder is inside the fence; their own sign-in folder is not readable by the session either", async () => {
    useTestHomes(); const outsideFenceRefusal = await fence();
    const mine = claudeRig("start", { personId: "pers-sage" }); const ctx = { personId: "pers-sage", workspace: mine.workspace };
    expect(outsideFenceRefusal(ctx, { effect: "file_read", detail: { path: join(mine.workspace, "hello.txt") } })).toBeNull();
    expect(outsideFenceRefusal(ctx, { effect: "file_read", detail: { path: join(personAgentEnv("pers-sage").CLAUDE_CONFIG_DIR!, ".credentials.json") } })).toMatch(/sign-in/i);
  });
  test.todo("the program's own reads that never ask Home (it ran `cat` without asking in the real check) are held by the operating system fence: bench check row19", () => undefined);
});
