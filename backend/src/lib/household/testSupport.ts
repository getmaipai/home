// Shared helpers for the household tool tests: a fake outcome, a fake run object.
import type { ToolExecutionOutcome } from "@/lib/turnContext";

export function conversationToolStub(): ToolExecutionOutcome {
  return { callId: "c", packageId: "fake_service", status: "succeeded", via: "tool_call", args: { action: "search", query: "beach" }, durationMs: 0, at: "2026-12-07T00:00:00Z",
    result: { reply: { text: "IMG_1 on a beach" }, data: { rows: [1, 2, 3] }, actions: [] } } as ToolExecutionOutcome;
}
