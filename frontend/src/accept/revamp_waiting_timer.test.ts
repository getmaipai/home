// A session waiting for the person neither counts nor reads Working.
import { describe, expect, test } from "bun:test";
import { activityLine } from "@/apps/code/codeActivity";
import type { CodeMessage } from "@/apps/code/codeApi";

const messages: CodeMessage[] = [{ id: "m1", seq: 1, role: "user", parts: [{ type: "text", text: "go" }], created_at: "2026-12-29T10:00:00.000Z" }];
const now = Date.parse("2026-12-29T10:17:14.000Z");

describe("the working line", () => {
  test("counts while working", () => expect(activityLine({ messages, running: true, state: "working", now })).toBe("Working 17:14"));
  test("says nothing about working while the session needs you", () => expect(activityLine({ messages, running: true, state: "needs_you", now })).toBeNull());
});
