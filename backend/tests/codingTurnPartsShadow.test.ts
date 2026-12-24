import { describe, expect, test } from "bun:test";
import { mapMessagesToTurnParts, type CodingMessageRow, type TurnPartRow } from "@/lib/codingTurnParts";
import { compareTurnParts } from "@/lib/codingTurnPartsShadow";

const row = (seq: number, role: CodingMessageRow["role"], parts: unknown[]): CodingMessageRow => ({
  id: `m${seq}`, sessionId: "s1", personId: "p1", seq, role, parts, createdAt: `2026-12-24T10:00:0${seq}.000Z`, hlc: `${seq}:0:test`,
});
const source = (): CodingMessageRow[] => [
  row(1, "user", [{ type: "text", text: "go" }]),
  row(2, "agent", [{ type: "tool", tool: "command", status: "done", summary: "s", exit_code: 0, output: "SECRET-OUT" }, { type: "text", text: "done" }]),
  row(3, "user", [{ type: "text", text: "more" }]),
  row(4, "agent", [{ type: "changes", files: [], total: 0 }]),
];
const parts = (src: CodingMessageRow[]): TurnPartRow[] =>
  structuredClone(mapMessagesToTurnParts("s1", src, new Set(["coding:s1:1", "coding:s1:3"]), () => "9:0:c").parts) as TurnPartRow[];

describe("CODE-08 step 2: shadow compare", () => {
  test("equal data is equal, with matching counts and checksums", () => {
    const src = source();
    const r = compareTurnParts(src, parts(src));
    expect(r.ok).toBe(true);
    expect(r.differences).toEqual([]);
    expect(r.messageCount).toBe(4);
    expect(r.partCount).toBe(4);
    expect(r.sourceChecksum).toBe(r.partsChecksum);
    expect(r.perKind.tool).toEqual({ source: 1, parts: 1 });
  });

  test("a missing part fails", () => {
    const src = source(); const p = parts(src); p.splice(1, 1);
    const r = compareTurnParts(src, p);
    expect(r.ok).toBe(false);
    expect(r.differences).toContainEqual({ kind: "missing", messageId: "m2" });
    expect(r.sourceChecksum).not.toBe(r.partsChecksum);
  });

  test("an extra part fails", () => {
    const src = source(); const p = parts(src);
    p.push({ ...p[0]!, id: "ctp:zz", messageId: "zz", seq: 9 });
    expect(compareTurnParts(src, p).differences).toContainEqual({ kind: "extra", messageId: "zz" });
  });

  test("a changed field fails and names the field, never the content", () => {
    const src = source(); const p = parts(src);
    (p[1]!.parts[0] as Record<string, unknown>).output = "CHANGED";
    const r = compareTurnParts(src, p);
    expect(r.ok).toBe(false);
    expect(r.differences).toContainEqual({ kind: "field", messageId: "m2", field: "parts" });
    expect(JSON.stringify(r)).not.toContain("SECRET-OUT");
    expect(JSON.stringify(r)).not.toContain("CHANGED");
    const p2 = parts(src); p2[0]!.sourceHlc = "7:0:x";
    expect(compareTurnParts(src, p2).differences).toContainEqual({ kind: "field", messageId: "m1", field: "hlc" });
    const p3 = parts(src); p3[3]!.role = "user";
    expect(compareTurnParts(src, p3).differences).toContainEqual({ kind: "field", messageId: "m4", field: "role" });
    const p4 = parts(src); p4[2]!.messageCreatedAt = "2020-01-01T00:00:00.000Z";
    expect(compareTurnParts(src, p4).differences).toContainEqual({ kind: "field", messageId: "m3", field: "created_at" });
  });

  test("a reordered part fails", () => {
    const src = source(); const p = parts(src);
    [p[1]!.seq, p[2]!.seq] = [p[2]!.seq, p[1]!.seq];
    const r = compareTurnParts(src, p);
    expect(r.ok).toBe(false);
    expect(r.differences.some((d) => d.kind === "order")).toBe(true);
  });

  test("the order of the input arrays does not matter, only seq does", () => {
    const src = source(); const p = parts(src).reverse();
    expect(compareTurnParts(src, p).ok).toBe(true);
  });
});
