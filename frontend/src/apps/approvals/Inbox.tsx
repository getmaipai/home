import type { ActivityItemView } from "@/lib/api";

/** Pending confirmation cards in the signed-in person's Activity response. */
export function approvalInbox(items: readonly ActivityItemView[]): ActivityItemView[] {
  return items.filter((item) => item.kind === "chat_ask" && item.state === "waiting" && !!item.conversationId);
}

export function waitingApprovalCount(items: readonly ActivityItemView[]): number {
  return approvalInbox(items).length;
}
