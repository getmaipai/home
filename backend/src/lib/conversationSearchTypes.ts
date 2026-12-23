// CHAT-19: the wire shapes of the chat search, in a file with no imports so the screen can use them as types.
export interface SnippetPart { text: string; match: boolean }
export interface ChatSearchChat { id: string; title: string | null; archived: boolean; updated_at: string }
export interface ChatSearchMessage {
  conversation_id: string;
  conversation_title: string | null;
  archived: boolean;
  turn_id: string;
  /** The id the thread draws this message with, so the screen can scroll to it. */
  message_id: string;
  speaker: "user" | "assistant";
  created_at: string;
  snippet: SnippetPart[];
}
export interface ChatSearchResult { chats: ChatSearchChat[]; messages: ChatSearchMessage[]; next_offset: number | null }
