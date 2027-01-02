// PREP-42: an existing chat that moves to an outside agent takes its conversation out of the home, so the person says yes first.
// The send path asks here and useAgentHandoffConfirm answers. With no dialog on screen the answer is no.
import { restoreToComposer } from "@/apps/chat/longPaste";
import { unstable_defaultDirectiveFormatter, type AssistantRuntime, type ThreadMessage } from "@assistant-ui/react";

export interface HandoffTurn { role: "user" | "assistant"; text: string }
/** Far under the hub's 200,000 character limit, with room for the new message. */
export const HANDOFF_LIMIT = 100_000;

/** Only what was on screen as words: no reasoning, tool output, system text or attached file contents. */
export function visibleTurns(messages: readonly ThreadMessage[]): HandoffTurn[] {
  return messages.flatMap((message) => {
    if (message.role === "system") return [];
    const raw = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
    const text = unstable_defaultDirectiveFormatter.parse(raw).map((s) => (s.kind === "mention" ? `@${s.label}` : s.text)).join("").trim();
    return text ? [{ role: message.role, text }] : [];
  });
}

/** The conversation, newest kept when long, then the new message. */
export function withHandoff(turns: readonly HandoffTurn[], next: string): string {
  if (!turns.length) return next;
  const head = "Earlier conversation in this chat:\n\n";
  const tail = `\n\n---\n\nNew message:\n\n${next}`;
  let room = HANDOFF_LIMIT - head.length - tail.length;
  const kept: string[] = [];
  for (let i = turns.length - 1; i >= 0 && room > 0; i--) {
    const line = `${turns[i]!.role === "user" ? "Person" : "Assistant"}: ${turns[i]!.text}`;
    if (line.length + 2 > room) {
      // The newest turn alone is too long: keep its end rather than nothing.
      if (!kept.length) kept.push(line.slice(-room));
      break;
    }
    kept.unshift(line);
    room -= line.length + 2;
  }
  return kept.length ? `${head}${kept.join("\n\n")}${tail}` : next;
}

export interface HandoffAsk { provider: string; answer(yes: boolean): void }
let ask: HandoffAsk | null = null;
let hosts = 0;
const listeners = new Set<() => void>();
const publish = (next: HandoffAsk | null) => { ask = next; listeners.forEach((listener) => listener()); };
export const getHandoffAsk = () => ask;
export function subscribeHandoff(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** The dialog registers itself; when the last one leaves, an open question is answered no. */
export function hostHandoff(): () => void { hosts++; return () => { hosts--; if (!hosts) ask?.answer(false); }; }

export function askHandoff(provider: string, signal?: AbortSignal): Promise<boolean> {
  ask?.answer(false);
  if (!hosts || signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const answer = (yes: boolean) => {
      if (ask?.answer !== answer) return;
      signal?.removeEventListener("abort", stop);
      publish(null);
      resolve(yes);
    };
    const stop = () => answer(false);
    signal?.addEventListener("abort", stop);
    publish({ provider, answer });
  });
}

/** After a Cancel: the message that went nowhere leaves the thread and its words and files go back in the box.
 * A retry of a message that already has an answer only drops the empty new reply. */
export function takeBackUnsent(runtime: AssistantRuntime, userId: string, replyId: string | undefined, text: string, files: readonly File[]): void {
  // Deferred so the run that asked has finished before its messages are removed.
  setTimeout(() => {
    const { messages } = runtime.thread.export();
    const retried = messages.some((m) => m.parentId === userId && m.message.id !== replyId);
    const user = messages.find((m) => m.message.id === userId);
    if (!user) return;
    const kept = messages.filter((m) => m.message.id !== replyId && (retried || m.message.id !== userId));
    const headId = retried ? messages.filter((m) => m.parentId === userId && m.message.id !== replyId).at(-1)!.message.id : user.parentId;
    runtime.thread.import({ headId, messages: kept });
    if (retried) return;
    const composer = runtime.thread.composer;
    if (!composer.getState().text) restoreToComposer(composer, text);
    for (const file of files) void composer.addAttachment(file).catch(() => undefined);
  }, 0);
}
