// A launched agent's temp folder is inside that person's own home, so the fence (which allows writes only there and in the workspace) lets its shell work.
import { expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

test("temp folder is under the person's own home, owner-only, and differs per person", async () => {
  const { personAgentEnv } = await import("@/lib/codingPersonHome");
  const { adapterEnv } = await import("@/lib/codingAcp");
  const sage = personAgentEnv("person-sage"), willow = personAgentEnv("person-willow");
  expect(sage.TMPDIR).toBe(join(sage.HOME!, "tmp"));
  expect(sage.CLAUDE_CODE_TMPDIR).toBe(sage.TMPDIR);
  expect(existsSync(sage.TMPDIR!)).toBe(true);
  expect(statSync(sage.TMPDIR!).mode & 0o777).toBe(0o700);
  expect(willow.TMPDIR).not.toBe(sage.TMPDIR);
  // The hub's own temp folder never reaches the program.
  expect(adapterEnv({ TMPDIR: "/var/folders/hub-temp", PATH: "/usr/bin" }, sage).TMPDIR).toBe(sage.TMPDIR);
});
