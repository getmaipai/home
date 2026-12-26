// Matrix row 2: a Codex turn streams text, tool calls, file edits and diffs. Replays the real adapter's recorded turn (fixture `start`) through Home's ACP agent.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodingEventBody } from "@maipai/spec/gen/ts/coding-event-body.js";
import { createAcpAgent } from "@/lib/codingAcp";
import { codexDiffsOf } from "@/lib/codingAcpCodex";
import type { CodingHost, CodingStreamEvent } from "@/lib/codingBridge";
import { recorded, replayLaunch, updatesOf } from "./fixture";

describe("Codex row 2: stream", () => {
  test("the recorded edit carries a diff block that reads as an added file inside the workspace", () => {
    const edits = updatesOf(recorded("start")).filter((u) => u.sessionUpdate === "tool_call" && u.kind === "edit");
    expect(edits.length).toBeGreaterThan(0);
    expect(codexDiffsOf(edits[0], "/workspace")).toEqual([{ path: "out.txt", change: "add", old_text: null, new_text: "done\n" }]);
    expect(codexDiffsOf({ content: [{ type: "content", content: { type: "text", text: "x" } }] })).toEqual([]);
  });
  test("through Home's agent: answer text, the edit tool start and end, and the turn's usage, all valid spec events", async () => {
    const streamed: CodingStreamEvent[] = [];
    const emitted: any[] = [];
    const host: CodingHost = { emit: (e) => { emitted.push(e); }, stream: (e) => streamed.push(e), permit: async () => "allow" };
    const agent = createAcpAgent({ worker: "codex", launch: () => replayLaunch("start"), workspaceOf: () => mkdtempSync(join(tmpdir(), "codex-row2-")), personOf: () => "p1", mayUseOutside: () => true, store: { get: () => null, set: () => undefined } });
    const result = await agent.runTurn({ sessionId: "csess-row2aa", turnId: "turn-1", tier: "standard", message: "make out.txt", signal: new AbortController().signal, host });
    const kinds = streamed.map((e) => e.kind);
    expect(kinds).toContain("text_delta"); expect(kinds).toContain("tool_start"); expect(kinds).toContain("tool_end"); expect(kinds.at(-1)).toBe("usage");
    const start = streamed.find((e) => e.kind === "tool_start")!;
    expect(start.detail.name).toBe("edit");
    expect(streamed.find((e) => e.kind === "tool_end")!.detail).toMatchObject({ tool_call_id: start.detail.tool_call_id, status: "ok" });
    expect(result.usage!.input_tokens).toBeGreaterThan(0);
    for (const e of streamed) expect(CodingEventBody.safeParse(e).success).toBe(true);
    // The file edit reaches Home as a written file once the call completed (the Changes view reads the workspace), and the tool card says what was edited.
    expect(emitted.filter((e) => e.kind === "file_write").map((e) => e.path)).toEqual(["/workspace/out.txt"]);
    expect(String(streamed.find((e) => e.kind === "tool_end")!.detail.output)).toContain("(+1 -0)");
  }, 30_000);
});
