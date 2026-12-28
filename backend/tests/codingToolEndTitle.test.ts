// A tool_end body keeps the optional final title (spec-v0.1.620): the bridge drops any event the typed body rejects, so the title must parse.
import { describe, expect, test } from "bun:test";
import { CodingEventBody } from "@maipai/spec/gen/ts/coding-event-body.js";
import { mapAcpUpdate } from "@/lib/codingAcp";

const parse = (detail: unknown) => CodingEventBody.safeParse({ kind: "tool_end", detail }).success;

describe("tool_end title", () => {
  const base = { tool_call_id: "t1", status: "ok" };
  test("parses with and without the optional title, and rejects a title over 300 characters", () => {
    expect(parse(base)).toBe(true);
    expect(parse({ ...base, title: "Run the tests" })).toBe(true);
    expect(parse({ ...base, title: "x".repeat(301) })).toBe(false);
  });
  test("the final title an adapter gives a finished call reaches the bridge-valid tool_end body", () => {
    const open = new Set<string>();
    mapAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Run", kind: "execute" }, open);
    const out = mapAcpUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "Run ls -la", status: "completed" }, open);
    const end = out.find((e) => e.kind === "tool_end");
    expect(end).toBeTruthy();
    expect(CodingEventBody.safeParse(end).success).toBe(true);
  });
});
