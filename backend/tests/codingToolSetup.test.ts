// OpenCode installs its plugin package from npm before the first model call whenever its config folder holds custom tools. The sandbox has no network,
// so every turn waited about two minutes for that install to fail (seen on a dev hub, 2026-12-17). The setup script must leave the folder looking installed.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ASK_PERSON_SETUP_SCRIPT, OPENCODE_CONFIG_HOME } from "@/lib/codingOpencode";

const temp = mkdtempSync(join(tmpdir(), "mph-oc-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

test("the setup script leaves nothing for OpenCode to install", () => {
  const run = Bun.spawnSync(["sh", "-c", ASK_PERSON_SETUP_SCRIPT.replaceAll(OPENCODE_CONFIG_HOME, temp)]);
  expect(run.exitCode).toBe(0);
  const dir = join(temp, "opencode");
  expect(existsSync(join(dir, "tool", "ask_person.ts"))).toBe(true);
  expect(existsSync(join(dir, "node_modules"))).toBe(true);
  const json = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  expect(Object.keys(json("package.json").dependencies)).toContain("@opencode-ai/plugin");
  expect(Object.keys(json("package-lock.json").packages[""].dependencies)).toContain("@opencode-ai/plugin");
});
