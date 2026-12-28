import type { CodeContext, CodeView } from "./codeApi";

/** What a thread's context meter shows. An outside agent reports its own window (the session view's context_meter); with no report there is no meter.
 * The local coder keeps the hub's /context figures. */
export function threadContext(view: Pick<CodeView, "session" | "context_meter"> | undefined, context: CodeContext | undefined): CodeContext | undefined {
  const kind = view?.session.agent_kind;
  if (kind !== "codex" && kind !== "claude_code") return context;
  const meter = view?.context_meter;
  return meter ? { used_tokens: meter.used, window_tokens: meter.size, source: "engine" } : undefined;
}
