/** Text shape shared by the live search head and its training data builder. */
export interface SearchAssistExchange {
  user: string;
  assistant: string;
}

const MAX_EXCHANGE_CHARS = 8_000;

function clip(value: string): string {
  return value.length <= MAX_EXCHANGE_CHARS ? value : value.slice(-MAX_EXCHANGE_CHARS);
}

export function searchAssistPairText(exchange: SearchAssistExchange | undefined, utterance: string): string {
  if (!exchange) return utterance;
  return `Previous question: ${clip(exchange.user)}\nPrevious answer: ${clip(exchange.assistant)}\nNew question: ${utterance}`;
}

/** Last complete user/assistant exchange in the already-rendered conversation window. */
export function previousSearchAssistExchange(messages: readonly { role: string; content: string }[]): SearchAssistExchange | undefined {
  let userIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") { userIndex = i; break; }
  }
  if (userIndex < 0) return undefined;
  let assistant = "";
  for (let i = userIndex + 1; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role === "assistant" && message.content.trim()) assistant = message.content;
  }
  const user = messages[userIndex]!.content.trim();
  return user && assistant.trim() ? { user, assistant: assistant.trim() } : undefined;
}
