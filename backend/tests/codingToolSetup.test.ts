// OpenCode installs its plugin package from npm before the first model call whenever its config folder holds custom tools. The sandbox has no network,
// so every turn waited about two minutes for that install to fail (seen on a dev hub, 2026-12-17). The setup script must leave the folder looking installed.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ASK_PERSON_SETUP_SCRIPT, ASK_PERSON_TOOL, OPENCODE_CONFIG_HOME, REQUEST_REVIEW_TOOL, SAVE_PROJECT_NOTE_TOOL } from "@/lib/codingOpencode";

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

// OpenCode reads each key of `args` as one parameter. A whole JSON schema there showed the model a single parameter named "properties",
// so no question card, review or note ever came through from a real run (seen on a dev hub, 2026-12-17).
test.each([
  ["ask_person", ASK_PERSON_TOOL, ["question", "options", "suggested"]],
  ["request_review", REQUEST_REVIEW_TOOL, ["summary"]],
  ["save_project_note", SAVE_PROJECT_NOTE_TOOL, ["text"]],
])("%s declares one args key for each parameter", (name, source, params) => {
  const tool = new Function(source.replace("export default", "return"))() as { args: Record<string, { type?: string }> };
  expect(Object.keys(tool.args)).toEqual(params);
  for (const param of params) expect(typeof tool.args[param]!.type).toBe("string");
});
