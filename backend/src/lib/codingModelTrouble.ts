// Why a Code session's model calls were failing, kept in memory only: the gateway notes it, and a turn that then ends in "the agent quit" says this instead. A code only, never the engine's words.
export type ModelTrouble = "model_refused" | "model_failed";
const noted = new Map<string, ModelTrouble>();

/** `status` is the engine's answer to a session's model call: 401 or 403 is a refusal, 5xx a failure; a success clears the note; anything else leaves it. */
export function noteModelCall(sessionId: string, status: number): void {
  if (status === 401 || status === 403) noted.set(sessionId, "model_refused");
  else if (status >= 500) noted.set(sessionId, "model_failed");
  else if (status >= 200 && status < 300) noted.delete(sessionId);
}

export const modelTrouble = (sessionId: string): ModelTrouble | undefined => noted.get(sessionId);
