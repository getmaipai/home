import { describe, expect, test } from "bun:test";
import { framesAfter } from "@/lib/codingStream";
import type { CodingMessageWire } from "@/lib/codingTranscript";

const message = (seq: number): CodingMessageWire => ({ id: `m${seq}`, session_id: "s", seq, role: "agent", parts: [{ type: "text", text: `${seq}` }], created_at: "2026-01-01" });
describe("framesAfter", () => {
  test("returns messages newer than cursor in sequence order", () => {
    expect(framesAfter([message(3), message(1), message(2)], 1)).toEqual([
      { seq: 2, type: "coding_message", data: message(2) },
      { seq: 3, type: "coding_message", data: message(3) },
    ]);
  });
});
