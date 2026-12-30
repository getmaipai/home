// PREP-34: the program colors its sign-in text even when colors are turned off; the link and code are read without the color codes.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { __setLoginSpawnerForTests, startConnect } from "@/lib/codingOutsideLogin";
import { useTestHomes } from "./codingClaudeCodeHarness";
import { person, startRig } from "./codingRig";

const E = "\x1b";
const TEXT = `1. Open this link\n   ${E}[94mhttps://auth.example.com/codex/device${E}[0m\n2. Enter this one-time code\n   ${E}[94mABCD-12345${E}[0m\n`;
let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); useTestHomes(); });
afterEach(() => { __setLoginSpawnerForTests(null); rig.restore(); });

test("a colored link and code come out clean", async () => {
  __setLoginSpawnerForTests(() => ({ stdout: new Response(TEXT).body, stderr: null, kill: () => undefined, exited: new Promise<number>(() => undefined) }));
  expect(await startConnect(person("adult").id, "codex")).toMatchObject({ state: "waiting", url: "https://auth.example.com/codex/device", code: "ABCD-12345" });
});
