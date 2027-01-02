import { describe, expect, test } from "bun:test";
import { activityOf, approvalWords, fileTreeOf, isBusy, languageOf, outputLines, parseDiff } from "./codeTranscript";
import type { CodeMessage } from "./codeApi";

const msg = (seq: number, parts: CodeMessage["parts"]): CodeMessage => ({ id: `m${seq}`, seq, role: "agent", parts, created_at: "2026-11-21T10:00:00.000Z" });

describe("activityOf", () => {
  test("reads commands, files and the latest plan from the transcript", () => {
    const a = activityOf([
      msg(1, [{ type: "plan", items: [{ text: "a", done: true }, { text: "b", done: false }] }, { type: "tool", tool: "file_write", status: "done", summary: "src/a.ts" }]),
      msg(2, [{ type: "tool", tool: "command", status: "failed", summary: "bun test", exit_code: 1 }, { type: "tool", tool: "file_write", status: "done", summary: "src/a.ts" }, { type: "plan", items: [{ text: "a", done: true }, { text: "b", done: true }] }]),
    ]);
    expect(a.files).toEqual(["src/a.ts"]);
    expect(a.commands.map((c) => [c.command, c.exitCode, c.status])).toEqual([["bun test", 1, "failed"]]);
    // PREP-51: the browser derives no plan; the Progress tab reads the hub's record.
    expect(a).not.toHaveProperty("plan");
  });
  test("an empty transcript has nothing", () => {
    expect(activityOf([])).toEqual({ commands: [], files: [] });
  });
});

test("fileTreeOf lists each folder once, ahead of its files", () => {
  expect(fileTreeOf(["src/b.ts", "src/lib/a.ts"]).map((n) => `${n.depth}:${n.kind}:${n.path}`)).toEqual(["0:folder:src", "1:file:src/b.ts", "1:folder:src/lib", "2:file:src/lib/a.ts"]);
});

test("a held request that only the person may start is named in plain words", () => {
  for (const effect of ["push", "pull_request", "host_new", "delete_session"]) expect(approvalWords(effect).title.endsWith("?")).toBe(true);
});

test("a session is busy while queued, starting, working or waiting on the person", () => {
  expect(["queued", "starting", "working", "needs_you"].every((s) => isBusy(s as never))).toBe(true);
  expect(["idle", "done", "failed", "paused", "archived"].some((s) => isBusy(s as never))).toBe(false);
});

test("a unified diff splits per file with line numbers, and hunk headers are not rows", () => {
  const diff = "diff --git a/src/a.ts b/src/a.ts\nindex 1..2 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -3,2 +3,3 @@ fn\n keep\n-old\n+new\n+more\n";
  expect(parseDiff(diff)["src/a.ts"]).toEqual([{ kind: "context", text: "keep", line: 3 }, { kind: "removed", text: "old", line: 4 }, { kind: "added", text: "new", line: 4 }, { kind: "added", text: "more", line: 5 }]);
});

test("command output becomes terminal lines, and a cut marker is reported", () => {
  expect(outputLines("a\nb\n")).toEqual({ lines: ["a", "b"], truncated: false });
  expect(outputLines("[earlier output cut]\nz").truncated).toBe(true);
  expect(outputLines(undefined)).toEqual({ lines: [], truncated: false });
  expect(languageOf("x/y.tsx")).toBe("tsx");
});

import { elapsedWords, repoLine, stageOf } from "./codeTranscript";
test("the live line says what the agent is doing, and the header never shows a raw repo string for a scratch session", () => {
  expect(stageOf("queued", null, [])).toBe("Waiting in line");
  expect(stageOf("queued", "Waiting for Max. 2 ahead of you.", [])).toContain("Max");
  expect(stageOf("starting", null, [])).toBe("Starting the sandbox");
  expect(stageOf("working", null, [])).toBe("Waiting for the model's first words");
  const user = { id: "u", seq: 1, role: "user" as const, parts: [{ type: "text" as const, text: "hi" }], created_at: "" };
  const said = { id: "a", seq: 2, role: "agent" as const, parts: [{ type: "text" as const, text: "Hello" }], created_at: "" };
  expect(stageOf("working", null, [user, said])).toBe("Writing the answer");
  expect(stageOf("working", null, [user, said, { ...user, id: "u2", seq: 3 }])).toBe("Waiting for the model's first words"); // an earlier turn's answer does not count
  expect(stageOf("working", null, [msg(1, [{ type: "tool", tool: "command", status: "running", summary: "ls" }])])).toBe("Running a command");
  expect(stageOf("working", null, [msg(1, [{ type: "tool", tool: "file_write", status: "done", summary: "a.ts" }])])).toBe("Writing a file");
  expect(repoLine({ kind: "none", work_branch: "maipai/x-abc" })).toBe("Scratch folder");
  expect(repoLine({ kind: "github", full_name: "willow/app", work_branch: "maipai/fix" })).toBe("willow/app · maipai/fix");
  expect(elapsedWords(65_000)).toBe("1 min 05 s");
  expect(elapsedWords(4_000)).toBe("4 s");
});

import { contextFraction, contextInk, stopWords, tokenWords } from "./codeTranscript";
test("a failed turn is explained in plain words by its reason code, each with a next step", () => {
  expect(stopWords("error", "feature_missing")).toContain("too old");
  expect(stopWords("error", "lock_not_ready")).toContain("sandbox is not ready");
  expect(stopWords("error", "unavailable")).toContain("could not reach");
  expect(stopWords("error", "model_not_loaded")).toContain("not loaded");
  expect(stopWords("error", "budget_spent")).toContain("budget");
  expect(stopWords("error", "not_allowed")).toContain("access changed");
  expect(stopWords("error", "gateway_unreachable")).toContain("coding gateway");
  expect(stopWords("error", "gateway_port_in_use")).toContain("Another program is using the port");
  expect(stopWords("error", "agent_exit")).toContain("quit unexpectedly");
  expect(stopWords("user")).toContain("You stopped");
  expect(stopWords("error", "zzz")).not.toContain("Stopped by a problem");
  for (const w of [stopWords("error"), stopWords("wall_clock"), stopWords("denied")]) expect(w.length).toBeGreaterThan(30);
});
test("the context ring goes calm, then warning, then critical, and says nothing it cannot know", () => {
  expect(contextInk(contextFraction(100, 1000))).toContain("done");
  expect(contextInk(contextFraction(700, 1000))).toContain("attention");
  expect(contextInk(contextFraction(900, 1000))).toContain("problem");
  expect(contextFraction(5, null)).toBeNull();
  expect(contextFraction(5000, 1000)).toBe(1);
  expect(tokenWords(208_000)).toBe("208K");
  expect(tokenWords(1_000_000)).toBe("1.0M");
});

import { pendingCards, toThreadMessages } from "./CodeThread";
test("the hub's transcript becomes thread messages: text, commands with output, requests, and no usage rows", () => {
  const out = toThreadMessages([
    { id: "u1", seq: 1, role: "user", parts: [{ type: "text", text: "go" }], created_at: "2026-11-21T10:00:00.000Z" },
    msg(2, [{ type: "text", text: "ok" }, { type: "tool", tool: "command", status: "done", summary: "ls", exit_code: 0, output: "a\n" }, { type: "approval", request_id: "creq-1", effect: "push", status: "pending" }, { type: "stopped", reason: "error", code: "x" }]),
    { id: "s1", seq: 3, role: "system", parts: [{ type: "usage", input: 1, output: 2 }], created_at: "2026-11-21T10:00:00.000Z" },
  ], false, true);
  expect(out.map((m) => m.role)).toEqual(["user", "assistant"]);
  const parts = out[1]!.content as { type: string; toolName?: string }[];
  // CODE-UI-04: the pending approval sits above the composer, so the transcript leaves it out.
  expect(parts.map((p) => p.toolName ?? p.type)).toEqual(["text", "command"]);
});
test("search parts render as shipped tool disclosures with the pattern and match count", () => {
  const out = toThreadMessages([msg(1, [
    { type: "tool", tool: "command", status: "done", summary: "pwd", output: "/workspace" },
    { type: "search", pattern: "TODO", matches: 4 },
    { type: "search", pattern: "src/", matches: 12 },
    { type: "subagent", task: "Find owner", ok: false, steps: 3 },
    { type: "tool", tool: "file_write", status: "done", summary: "src/a.ts" },
    { type: "plan", items: [{ text: "Inspect", done: true }, { text: "Fix", done: false }] },
  ])], false);
  const parts = out[0]!.content as { type: string; toolName?: string; args?: Record<string, unknown> }[];
  expect(parts.map((p) => p.toolName ?? p.type)).toEqual(["command", "search", "search", "subagent", "file_write", "plan"]);
  expect(parts.slice(1, 3).map((p) => p.args)).toEqual([
    { pattern: "TODO", matches: 4 }, { pattern: "src/", matches: 12 },
  ]);
  expect(parts[3]!.args).toEqual({ task: "Find owner", steps: 3, ok: false });
});
test("waiting cards leave the transcript and sit above the composer, oldest first; settled ones stay put", () => {
  const list = [msg(1, [{ type: "question", request_id: "q", question: "Which?", options: ["a"] }, { type: "approval", request_id: "a1", effect: "push", status: "allowed" }]), msg(2, [{ type: "approval", request_id: "a2", effect: "command", status: "pending" }, { type: "review", request_id: "r", summary: "Look", done: true }])];
  expect(pendingCards(list).map((c) => c.name)).toEqual(["question", "approval"]);
  const shown = toThreadMessages(list, false).flatMap((m) => (m.content as readonly { toolName?: string }[]).map((p) => p.toolName));
  expect(shown).toEqual(["approval", "review"]);
});

describe("stop words for the local coder's own codes", () => {
  test("each code has its own line that says what happened and what to do", () => {
    expect(stopWords("error", "agent_idle")).toContain("stopped answering");
    expect(stopWords("error", "agent_version")).toContain("not the version Home expects");
    expect(stopWords("error", "leftover_run")).toContain("earlier run");
    for (const code of ["agent_idle", "folder_full", "agent_version", "leftover_run"]) expect(stopWords("error", code)).toMatch(/send your message again/i);
  });
  test("a full work folder is not mistaken for an old engine", () => {
    expect(stopWords("error", "folder_full")).toContain("work folder is full");
    expect(stopWords("error", "folder_full")).not.toContain("too old");
  });
});

test("an outside helper's card names who would be started, not a command", () => {
  expect(approvalWords("command", "codex").title).toBe("Start a Codex helper?");
  expect(approvalWords("command", "claude-code").title).toBe("Start a Claude Code helper?");
  expect(approvalWords("command").title).toBe("The agent wants to run a command");
});
