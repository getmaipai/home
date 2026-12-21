import { approvalInbox, waitingApprovalCount } from "./Inbox";
import type { ActivityItemView } from "@/lib/api";

const item = (patch: Partial<ActivityItemView> = {}): ActivityItemView => ({ id: "job:ask:one", source: "job", kind: "chat_ask", state: "waiting", title: "Kitchen light", line: "Turn on the light?", percent: null, typicalMinutes: null, href: "/chat?conversation=one", conversationId: "one", at: "2026-12-01T00:00:00Z", ...patch });

test("shows only live pending cards that open their source conversation", () => {
  const rows = approvalInbox([item(), item({ id: "job:ask:done", state: "done" }), item({ id: "job:ask:no-chat", conversationId: undefined })]);
  expect(rows.map((row) => row.conversationId)).toEqual(["one"]);
  expect(waitingApprovalCount(rows)).toBe(1);
});
import { expect, test } from "bun:test";
