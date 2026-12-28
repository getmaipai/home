// Claude Code row 2: one turn streams text, tool calls, a file edit and its diff. Replays a recording of the real adapter.
import { describe, expect, test } from "bun:test";
import { CodingEventBody } from "@maipai/spec/gen/ts/coding-event-body.js";
import { stripClaudeBanner } from "@/lib/codingWorkers/claudeCode";
import { claudeRig, runTurn, seenHost } from "./codingClaudeCodeHarness";

describe("Claude Code row 2: the turn stream", () => {
  test("text, a command and a file write arrive as spec events, in the program's own words", async () => {
    const rig = claudeRig("start"); const seen = seenHost();
    await runTurn(rig, seen.host);
    for (const e of seen.streamed) expect(CodingEventBody.safeParse(e).success).toBe(true);
    const kinds = seen.streamed.map((e) => e.kind);
    expect(kinds).toContain("text_delta"); expect(kinds.filter((k) => k === "tool_start")).toHaveLength(2); expect(kinds.filter((k) => k === "tool_end")).toHaveLength(2);
    expect(seen.streamed.filter((e) => e.kind === "tool_end").every((e) => e.detail.status === "ok")).toBe(true);
    expect(seen.text()).toBe("Done. `hello.txt` says \"hello from the check\", and `out.txt` now holds \"done\".");
    expect(String(seen.streamed.find((e) => e.kind === "tool_end")!.detail.output)).toContain("hello from the check");
  });
  test("the file the program wrote is recorded as a change once its tool call completed (the real diff arrives on an earlier update)", async () => {
    const rig = claudeRig("start"); const seen = seenHost();
    await runTurn(rig, seen.host);
    const writes = seen.emitted.filter((e) => e.kind === "file_write");
    expect(writes).toHaveLength(1);
    expect(String((writes[0] as { path: string }).path)).toMatch(/out\.txt$/);
  });
  test("a denied write is never recorded as a change", async () => {
    const rig = claudeRig("deny"); const seen = seenHost((r) => (r.effect === "file_write" ? "deny" : "allow"));
    await runTurn(rig, seen.host);
    expect(seen.emitted.filter((e) => e.kind === "file_write")).toHaveLength(0);
  });
  test("the program's Remote Control status line is not part of an answer", () => {
    expect(stripClaudeBanner("Remote Control connected: open the link\nHello")).toBe("Hello");
    expect(stripClaudeBanner("Hello")).toBe("Hello");
  });
});
