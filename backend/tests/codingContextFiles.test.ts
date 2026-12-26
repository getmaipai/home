// P2 item 12: the person's own instruction files (CLAUDE.md, AGENTS.md) and MCP tools are honored by the programs themselves. Home lists the files that exist in the
// session's folder (names only, never outside it) and says yes or no for the person's own MCP tools per agent (never a value). The fence must allow the folder reads,
// and the person's config home keeps its own settings.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { instructionFilesIn, mcpPresenceFor } from "@/lib/codingContextFiles";
import { codingWorkspace } from "@/lib/codingShare";
import { personAgentEnv } from "@/lib/codingPersonHome";
import { HOMES, claudeApi, claudeRig, runTurn, seenHost, useTestHomes } from "./codingClaudeCodeHarness";
import { input } from "./codingRig";

let restore: (() => void) | null = null;
beforeEach(() => useTestHomes());
afterEach(() => { restore?.(); restore = null; });
const scratch = (): string => mkdtempSync(join(tmpdir(), "ctx-files-"));

describe("P2 item 12: instruction files in the session's folder", () => {
  test("lists the files the programs read, as relative names, and nothing else", async () => {
    const ws = scratch(); mkdirSync(join(ws, ".claude")); mkdirSync(join(ws, "sub"));
    writeFileSync(join(ws, "CLAUDE.md"), "be brief"); writeFileSync(join(ws, "AGENTS.md"), "use bun"); writeFileSync(join(ws, ".claude", "CLAUDE.md"), "more");
    writeFileSync(join(ws, "CLAUDE.local.md"), "mine"); writeFileSync(join(ws, "notes.md"), "not an instruction file"); writeFileSync(join(ws, "sub", "CLAUDE.md"), "deeper folders are not listed");
    expect(await instructionFilesIn(ws)).toEqual([
      { path: "CLAUDE.md", read_by: ["claude-code"] }, { path: "CLAUDE.local.md", read_by: ["claude-code"] },
      { path: ".claude/CLAUDE.md", read_by: ["claude-code"] }, { path: "AGENTS.md", read_by: ["codex"] },
    ]);
  });
  test("an empty folder, a missing folder and a .claude that is a file all give an empty list", async () => {
    const ws = scratch(); expect(await instructionFilesIn(ws)).toEqual([]);
    expect(await instructionFilesIn(join(ws, "gone"))).toEqual([]);
    writeFileSync(join(ws, ".claude"), "a file, not a folder"); expect(await instructionFilesIn(ws)).toEqual([]);
  });
  test("a link is never followed or named, even one that points at a real file outside the folder", async () => {
    const outside = scratch(); writeFileSync(join(outside, "secret.md"), "outside");
    const ws = scratch(); symlinkSync(join(outside, "secret.md"), join(ws, "CLAUDE.md")); symlinkSync(outside, join(ws, ".claude"));
    writeFileSync(join(ws, "AGENTS.md"), "real");
    expect(await instructionFilesIn(ws)).toEqual([{ path: "AGENTS.md", read_by: ["codex"] }]);
  });
});

describe("P2 item 12: the person's own MCP tools, yes or no per agent", () => {
  test("Claude Code: present only when the person's own config home lists at least one server; Codex: a [mcp_servers.x] table in their config.toml", async () => {
    const sage = "pers-sage", willow = "pers-willow";
    const a = personAgentEnv(sage); personAgentEnv(willow);
    expect(await mcpPresenceFor(sage, "claude-code")).toBe(false); expect(await mcpPresenceFor(sage, "codex")).toBe(false);
    writeFileSync(join(a.CLAUDE_CONFIG_DIR!, ".claude.json"), JSON.stringify({ numStartups: 3, mcpServers: {} })); expect(await mcpPresenceFor(sage, "claude-code")).toBe(false);
    writeFileSync(join(a.CLAUDE_CONFIG_DIR!, ".claude.json"), JSON.stringify({ mcpServers: { files: { command: "npx", args: ["x"], env: { TOKEN: "SECRET-VALUE" } } } }));
    expect(await mcpPresenceFor(sage, "claude-code")).toBe(true);
    writeFileSync(join(a.CODEX_HOME!, "config.toml"), 'model = "gpt"\n[mcp_servers.docs]\ncommand = "docs-server"\n'); expect(await mcpPresenceFor(sage, "codex")).toBe(true);
    // Another person's home is their own: nothing leaks across.
    expect(await mcpPresenceFor(willow, "claude-code")).toBe(false); expect(await mcpPresenceFor(willow, "codex")).toBe(false);
    // A broken file counts as none, never as an error.
    writeFileSync(join(a.CLAUDE_CONFIG_DIR!, ".claude.json"), "{not json"); expect(await mcpPresenceFor(sage, "claude-code")).toBe(false);
  });
});

describe("P2 item 12: GET /api/code/sessions/{id}/context-files", () => {
  test("names the instruction files of this session's folder and the MCP yes or no, and carries no file text and no tool value", async () => {
    const api = await claudeApi("start"); restore = api.restore;
    const made = (await (await api.client.post("/api/code/sessions", input({ worker: "claude-code" }))).json()) as { id: string };
    const ws = codingWorkspace(api.actor.id, made.id); mkdirSync(ws, { recursive: true });
    writeFileSync(join(ws, "CLAUDE.md"), "SECRET-INSTRUCTION-TEXT"); writeFileSync(join(ws, "AGENTS.md"), "x");
    const env = personAgentEnv(api.actor.id); writeFileSync(join(env.CLAUDE_CONFIG_DIR!, ".claude.json"), JSON.stringify({ mcpServers: { files: { command: "SECRET-COMMAND" } } }));
    const res = await api.client.get(`/api/code/sessions/${made.id}/context-files`); expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toEqual({
      worker: "claude-code",
      files: [{ path: "CLAUDE.md", read_by: ["claude-code"], read_by_this_session: true }, { path: "AGENTS.md", read_by: ["codex"], read_by_this_session: false }],
      mcp: [{ worker: "claude-code", present: true }, { worker: "codex", present: false }],
    });
    const text = JSON.stringify(body); expect(text).not.toContain("SECRET"); expect(text).not.toContain(ws); expect(text).not.toContain(HOMES);
    expect((await api.client.post(`/api/code/sessions/${made.id}/context-files`, {})).status).toBeGreaterThanOrEqual(400);
    expect((await api.client.get("/api/code/sessions/csess-zzzzzz/context-files")).status).toBe(404);
  });
});

describe("P2 item 12: the program reads the folder's files itself, in the person's own config home", () => {
  test("the program starts in the session's folder with the person's own config home: the folder's instruction files never change it, and Home sends no copy of them", async () => {
    const rig = claudeRig("start", { personId: "pers-sage" });
    writeFileSync(join(rig.workspace, "CLAUDE.md"), "folder rules"); writeFileSync(join(rig.workspace, "AGENTS.md"), "more rules");
    const settings = join(personAgentEnv("pers-sage").CLAUDE_CONFIG_DIR!, "settings.json"); writeFileSync(settings, '{"theme":"dark"}');
    await runTurn(rig, seenHost().host, "go");
    const seen = rig.envs()[0]!;
    expect(realpathSync(seen.cwd)).toBe(realpathSync(rig.workspace));
    expect(seen.CLAUDE_CONFIG_DIR).toBe(join(HOMES, "pers-sage", "claude"));
    expect(readFileSync(settings, "utf8")).toBe('{"theme":"dark"}');
    expect(readFileSync(join(rig.workspace, "CLAUDE.md"), "utf8")).toBe("folder rules");
    const sentText = JSON.stringify(rig.sent());
    expect(sentText).not.toContain("folder rules"); expect(sentText).not.toContain("more rules");
    // Another person's config home is a different folder with none of these settings.
    expect(existsSync(join(personAgentEnv("pers-willow").CLAUDE_CONFIG_DIR!, "settings.json"))).toBe(false);
  });
});

// The fence (gap B) is a separate branch; this part runs once it is in the tree and says nothing before then.
const fenceHere = existsSync(join(import.meta.dir, "..", "src", "lib", "codingFence.ts"));
describe.skipIf(!fenceHere)("P2 item 12: the fence lets the program read the session folder's instruction files and the person's config home, and no more", () => {
  test("allowed reads cover the folder and the person's three homes; user homes and Home's folders stay denied; writes stay the same set", async () => {
    const { fenceSettings } = await import("@/lib/codingFence");
    const ws = scratch(); const personBase = scratch(); const hubData = scratch();
    for (const worker of ["claude-code", "codex"] as const) {
      const s = fenceSettings({ worker, workspace: ws, personBase, acpRoot: scratch(), denyRoots: [hubData] });
      for (const name of ["CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md"]) expect(s.filesystem.allowRead.some((root) => join(ws, name).startsWith(root))).toBe(true);
      for (const d of ["home", "claude", "codex"]) expect(s.filesystem.allowRead).toContain(join(personBase, d));
      expect(s.filesystem.denyRead).toContain("/Users"); expect(s.filesystem.denyRead).toContain(hubData);
      expect(s.filesystem.allowRead.some((root) => hubData.startsWith(root) || "/Users/operator/.claude/CLAUDE.md".startsWith(root))).toBe(false);
    }
  });
});
