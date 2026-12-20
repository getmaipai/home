import { expect, mock, spyOn, test } from "bun:test";
import { api } from "@/lib/api";
import { createChatFeedbackAdapter } from "./chatActionBar";

test("a failed save removes the lit thumb", async () => {
  spyOn(api, "submitConversationFeedback").mockRejectedValue(new Error("offline"));
  const clearRating = mock(() => {});
  createChatFeedbackAdapter({ clearRating }).submit({ type: "positive", message: { id: "m1", metadata: { custom: { turnId: "t1" } } } } as never);
  await new Promise((r) => setTimeout(r, 0));
  expect(clearRating).toHaveBeenCalledWith("m1");
});

test("a saved rating leaves the thumb alone", async () => {
  spyOn(api, "submitConversationFeedback").mockResolvedValue({ id: "rf-test", verdict: "down", reason: null, reasons: null, note: null } as never);
  const clearRating = mock(() => {});
  createChatFeedbackAdapter({ clearRating }).submit({ type: "negative", message: { id: "m2", metadata: { custom: { turnId: "t2" } } } } as never);
  await new Promise((r) => setTimeout(r, 0));
  expect(clearRating).not.toHaveBeenCalled();
});
