import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codingProgramPath } from "@/lib/codingAgentInstall";

const put = (path: string): string => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, "#!/bin/sh\n"); chmodSync(path, 0o755); return path; };

describe("the claude program that comes with the coding component", () => {
  test("is found inside the agent SDK package when nothing is linked in .bin", () => {
    const root = mkdtempSync(join(tmpdir(), "coding-root-"));
    const bundled = put(join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${process.platform}-${process.arch}`, "claude"));
    expect(codingProgramPath("claude", { root, path: "" })).toBe(bundled);
    expect(codingProgramPath("codex", { root, path: "" })).toBeNull();
  });
  test("a linked program still wins", () => {
    const root = mkdtempSync(join(tmpdir(), "coding-root-"));
    put(join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${process.platform}-${process.arch}`, "claude"));
    const linked = put(join(root, "node_modules", ".bin", "claude"));
    expect(codingProgramPath("claude", { root, path: "" })).toBe(linked);
  });
});
