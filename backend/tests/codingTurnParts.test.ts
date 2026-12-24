import { describe, expect, test } from "bun:test";
import { assignTurnKeys, mapMessagesToTurnParts, partKindsOf, restoreMessage, type CodingMessageRow } from "@/lib/codingTurnParts";

const row = (seq: number, role: CodingMessageRow["role"], parts: unknown[]): CodingMessageRow => ({
  id: `m${seq}`, sessionId: "s1", personId: "p1", seq, role, parts, createdAt: `2026-12-24T10:00:0${seq}.000Z`, hlc: `${seq}:0:test`,
});
const rich: CodingMessageRow[] = [
  row(1, "user", [{ type: "text", text: "run it" }]),
  row(2, "agent", [
    { type: "text", text: "On it." },
    { type: "tool", tool: "command", status: "done", summary: "ran tests", exit_code: 0, output: "ok\n" },
    { type: "approval", request_id: "r1", effect: "run", status: "allowed", detail: "bun test", session_scope: true, where: { computer: "c", level: "folders", folder: "/x" } },
    { type: "question", request_id: "q1", question: "Which?", options: ["a", "b"], answered: "a", suggested: 1 },
    { type: "changes", files: [{ path: "a.ts", additions: 1, deletions: 0 }], total: 1 },
  ]),
  row(3, "system", [{ type: "usage", input: 10, output: 5 }]),
  row(4, "user", [{ type: "text", text: "again" }]),
  row(5, "agent", [{ type: "compaction", label: "Thread compacted", text: "t", keep_from_seq: 2 }, { type: "stopped", reason: "error", code: "x" }]),
];
const stamp = () => "9:0:copy";

describe("CODE-08 step 2: coding message to turn parts", () => {
  test("a user message opens a turn and agent and system messages join it", () => {
    const keys = assignTurnKeys("s1", rich);
    expect(keys.get("m1")).toBe("coding:s1:1");
    expect(keys.get("m2")).toBe("coding:s1:1");
    expect(keys.get("m3")).toBe("coding:s1:1");
    expect(keys.get("m4")).toBe("coding:s1:4");
    expect(keys.get("m5")).toBe("coding:s1:4");
  });

  test("one part row per message, parts byte for byte, every source field recoverable", () => {
    const turns = new Set(["coding:s1:1", "coding:s1:4"]);
    const { parts, unplaced } = mapMessagesToTurnParts("s1", rich, turns, stamp);
    expect(unplaced).toEqual([]);
    expect(parts.length).toBe(rich.length);
    for (const [i, source] of rich.entries()) {
      const p = parts[i]!;
      expect(JSON.stringify(p.parts)).toBe(JSON.stringify(source.parts));
      expect(restoreMessage(p, { sessionId: "s1", personId: "p1" })).toEqual(source);
    }
    expect(parts[2]!.turnId).toBe("coding:s1:1");
  });

  test("ids are derived from the message id so a second run makes the same rows", () => {
    const turns = new Set(["coding:s1:1", "coding:s1:4"]);
    const a = mapMessagesToTurnParts("s1", rich, turns, stamp).parts.map((p) => p.id);
    const b = mapMessagesToTurnParts("s1", rich, turns, stamp).parts.map((p) => p.id);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(rich.length);
  });

  test("a message whose own turn row does not exist falls back to the nearest earlier turn, then a later one", () => {
    const lead = [row(1, "system", [{ type: "usage", input: 1, output: 1 }]), ...rich.slice(0).map((r) => ({ ...r, id: `x${r.seq}`, seq: r.seq + 1 }))];
    const turns = new Set(["coding:s1:2", "coding:s1:5"]);
    const { parts, unplaced } = mapMessagesToTurnParts("s1", lead, turns, stamp);
    expect(unplaced).toEqual([]);
    expect(parts[0]!.turnId).toBe("coding:s1:2");
    const none = mapMessagesToTurnParts("s1", rich, new Set(), stamp);
    expect(none.parts).toEqual([]);
    expect(none.unplaced.length).toBe(rich.length);
  });

  test("part kinds come from the real data, counted per kind", () => {
    expect(partKindsOf(rich.flatMap((r) => r.parts))).toEqual({ text: 3, tool: 1, approval: 1, question: 1, changes: 1, usage: 1, compaction: 1, stopped: 1 });
  });
});
