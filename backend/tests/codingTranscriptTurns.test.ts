import { describe, expect, test } from "bun:test";
import type { CodingMessageWire, CodingPart } from "@/lib/codingTranscript";
import { mapTranscriptToTurns } from "@/lib/codingTranscriptTurns";

let seq = 0;
const msg = (role: CodingMessageWire["role"], parts: CodingPart[], at = "2026-12-01T10:00:00.000Z"): CodingMessageWire =>
  ({ id: `m${++seq}`, session_id: "s1", seq, role, parts, created_at: at });
const text = (t: string): CodingPart => ({ type: "text", text: t });

describe("mapTranscriptToTurns (rule 12 transcript move, pure part)", () => {
  test("a user message and the agent messages after it become one turn", () => {
    seq = 0;
    const turns = mapTranscriptToTurns("s1", [
      msg("user", [text("fix the bug")], "2026-12-01T10:00:00.000Z"),
      msg("agent", [text("Looking.")], "2026-12-01T10:00:05.000Z"),
      msg("agent", [text("Done.")], "2026-12-01T10:00:09.000Z"),
      msg("user", [text("thanks")], "2026-12-01T10:05:00.000Z"),
      msg("agent", [text("Welcome.")], "2026-12-01T10:05:02.000Z"),
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ userText: "fix the bug", replyText: "Looking.\n\nDone.", createdAt: "2026-12-01T10:00:00.000Z" });
    expect(turns[1]).toMatchObject({ userText: "thanks", replyText: "Welcome." });
  });

  test("the key is stable per session and first message, so importing twice finds the same turn", () => {
    seq = 0;
    const input = [msg("user", [text("a")]), msg("agent", [text("b")])];
    const first = mapTranscriptToTurns("s1", input);
    const again = mapTranscriptToTurns("s1", input);
    expect(first.map((t) => t.key)).toEqual(again.map((t) => t.key));
    expect(first[0]!.key).toBe("coding:s1:1");
    expect(mapTranscriptToTurns("s2", input)[0]!.key).toBe("coding:s2:1");
  });

  test("a grown transcript keeps the earlier keys and adds new ones", () => {
    seq = 0;
    const base = [msg("user", [text("a")]), msg("agent", [text("b")])];
    const grown = [...base, msg("user", [text("c")]), msg("agent", [text("d")])];
    const keys = mapTranscriptToTurns("s1", grown).map((t) => t.key);
    expect(keys.slice(0, 1)).toEqual(mapTranscriptToTurns("s1", base).map((t) => t.key));
    expect(keys).toHaveLength(2);
  });

  test("tool, plan, approval, stopped and notice parts become plain lines; usage and system messages are dropped", () => {
    seq = 0;
    const turns = mapTranscriptToTurns("s1", [
      msg("user", [text("run the tests")]),
      msg("agent", [
        { type: "plan", items: [{ text: "run tests", done: true }, { text: "fix", done: false }] },
        { type: "tool", tool: "command", status: "done", summary: "bun test", exit_code: 0 },
        { type: "tool", tool: "file_write", status: "failed", summary: "edit a.ts" },
        { type: "approval", request_id: "r1", effect: "push to origin", status: "denied" },
        { type: "notice", text: "Checkpoint saved." },
        { type: "stopped", reason: "user" },
      ]),
      msg("system", [{ type: "usage", input: 10, output: 5 }]),
    ]);
    expect(turns).toHaveLength(1);
    const reply = turns[0]!.replyText;
    expect(reply).toContain("[x] run tests");
    expect(reply).toContain("[ ] fix");
    expect(reply).toContain("Ran: bun test");
    expect(reply).toContain("Failed: edit a.ts");
    expect(reply).toContain("Asked to push to origin: denied");
    expect(reply).toContain("Checkpoint saved.");
    expect(reply).toContain("Stopped: user");
    expect(reply).not.toContain("usage");
  });

  test("agent messages before any user message form a turn with empty user text; a last user message with no reply has empty reply", () => {
    seq = 0;
    const turns = mapTranscriptToTurns("s1", [msg("agent", [text("Hello, ready.")]), msg("user", [text("go")])]);
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ userText: "", replyText: "Hello, ready." });
    expect(turns[1]).toMatchObject({ userText: "go", replyText: "" });
  });

  test("an empty transcript, and a transcript of only system messages, give no turns", () => {
    seq = 0;
    expect(mapTranscriptToTurns("s1", [])).toEqual([]);
    expect(mapTranscriptToTurns("s1", [msg("system", [{ type: "usage", input: 1, output: 1 }])])).toEqual([]);
  });
});
