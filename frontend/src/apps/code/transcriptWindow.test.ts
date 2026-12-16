import { expect, test } from "bun:test";
import type { CodeMessage } from "./codeApi";
import { mergeMessages, pollCursor, refreshWindow } from "./transcriptWindow";

const row = (seq: number, parts: CodeMessage["parts"] = [{ type: "text", text: `m${seq}` }]): CodeMessage => ({ id: `m${seq}`, seq, role: "agent", parts, created_at: "2026-12-16T00:00:00Z" });
const seqs = (rows: readonly CodeMessage[]) => rows.map((m) => m.seq);

test("merge replaces a changed row and keeps the rest in order", () => {
  const merged = mergeMessages([row(1), row(2)], [row(2, [{ type: "notice", text: "new" }]), row(3)]);
  expect(seqs(merged)).toEqual([1, 2, 3]);
  expect(merged[1]!.parts[0]).toEqual({ type: "notice", text: "new" });
});

test("a refetch of the newest page keeps earlier loaded pages", () => {
  const next = refreshWindow({ messages: [row(1), row(2), row(3), row(4)], hasEarlier: false }, { messages: [row(3), row(4), row(5)], hasEarlier: true });
  expect(seqs(next.messages)).toEqual([1, 2, 3, 4, 5]);
  expect(next.hasEarlier).toBe(false);
});

test("a refetch with a gap drops the old rows", () => {
  const newest = { messages: [row(80), row(81)], hasEarlier: true };
  expect(refreshWindow({ messages: [row(1), row(2)], hasEarlier: false }, newest)).toEqual(newest);
});

test("the poll reaches back to a row still waiting on an answer", () => {
  const pending = row(3, [{ type: "approval", request_id: "creq-1", effect: "x", status: "pending" }]);
  expect(pollCursor([row(1), row(2), pending, row(4), row(5)])).toBe(2);
  expect(pollCursor([row(1), row(2)])).toBe(1);
  expect(pollCursor([])).toBe(0);
});
