// CODE-NOTIFY-02 (review): the one place that says where a coding session's alert opens. The alert action in lib/notifications.ts and the
// closed-phone waiting route both ask here, so they cannot disagree. A read only: it never creates a conversation.
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { conversations } from "@/db/schema";

/** The chat that holds this person's coding session, or null when it has none yet. */
export function codingChatConversation(personId: string, sessionId: string): string | null {
  return db.select({ id: conversations.id }).from(conversations)
    .where(and(eq(conversations.codingSessionId, sessionId), eq(conversations.personId, personId), ne(conversations.status, "deleted"), ne(conversations.mode, "temporary"))).get()?.id ?? null;
}

/** The address a tap opens: the session's chat, or the old Code address (which redirects, and makes the chat) when it has none yet. */
export function codingChatAddress(personId: string, sessionId: string): string {
  const conversationId = codingChatConversation(personId, sessionId);
  return conversationId ? `/chat?conversation=${encodeURIComponent(conversationId)}` : `/apps/code/${sessionId}`;
}
