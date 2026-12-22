import { describe, expect, test } from "bun:test";
import { followFrames, formatReport } from "../scripts/code-real-run";

describe("real coding run helpers", () => {
  test("follows fragmented NDJSON and answers each permission request once", async () => {
    const answers: string[] = [];
    const frames = [
      { seq: 1, type: "coding_request", data: { request_id: "creq-abc123", effect: "command" } },
      { seq: 2, type: "coding_message", data: { role: "assistant", parts: [{ type: "text", text: "working" }] } },
    ];
    let reads = 0;
    const result = await followFrames({
      read: async () => reads++ === 0 ? `${JSON.stringify(frames[0])}\n{"seq":2,"type":"coding_message",` : `${JSON.stringify(frames[1]).slice(0, -1)}\n`,
      state: async () => "idle",
      answer: async (id) => { answers.push(id); },
      onFrame: () => undefined,
      deadline: Date.now() + 1000,
    });
    expect(result).toBe("idle");
    expect(answers).toEqual(["creq-abc123"]);
  });

  test("formats a compact run report with the tested file and elapsed time", () => {
    expect(formatReport({ steps: ["created", "tested"], files: ["src/answer.ts"], test: "pass", elapsedMs: 1234, model: "model-x", tier: "standard" }))
      .toContain("Files changed: src/answer.ts");
  });
});
