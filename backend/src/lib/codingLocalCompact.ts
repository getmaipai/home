// Compacting the local coder's conversation with Pi's own compaction. Pi 1.6.0 compacts by itself at the window's edge; a person's ask is the same
// compaction run on request. Its built in `/compact` is a terminal command and a `pi --mode json` round sends it to the model as plain text, so the round
// loads one small extension that registers `/maipai-compact` and calls the extension API's `ctx.compact()`. The round is an ordinary queued coding round
// (same queue, same level rules, same sandbox); only its message differs.
import type { CodingAgent } from "@/lib/codingTurns";

export const LOCAL_COMPACT_REQUEST = "/compact";
export const LOCAL_COMPACT_COMMAND = "/maipai-compact";
const EXTENSION_FILE = "local-compact.mjs";
export const LOCAL_COMPACT_EXTENSION = `export default function(pi) {
  pi.registerCommand("maipai-compact", { description: "Summarize older steps to free room", handler: async (_args, ctx) => {
    await new Promise((resolve) => ctx.compact({ onComplete: () => resolve(), onError: () => resolve() }));
  } });
}`;

/** True for a message that asks for compaction ("/compact", what the Compact button queues). */
/** The turn worker puts a compaction summary ahead of the person's message (`${context}${message}`, the context ending in a blank line), so the request is the whole message or the last paragraph after that blank line. */
export const isLocalCompactRequest = (message: string): boolean => /^(?:[\s\S]*\n\n)?\s*\/compact\s*$/i.test(message);

/** The round's shell script with the compact extension written next to the others and loaded; unchanged for a runner that does not run the script. */
export function withLocalCompact(script: string, enabled = true): string {
  if (!enabled) return script;
  const write = `cat > "$PI_CODING_AGENT_DIR/extensions/${EXTENSION_FILE}" <<'MAIPAI_PI_LOCAL_EOF'\n${LOCAL_COMPACT_EXTENSION}\nMAIPAI_PI_LOCAL_EOF`;
  return script.replace(/^exec pi --mode json /m, `${write}\nexec pi --mode json -e "$PI_CODING_AGENT_DIR/extensions/${EXTENSION_FILE}" `);
}

/** Agents that can run the compact round (the hub's sandbox Pi). A paired computer's helper does not load the extension, so it cannot. */
const localCoders = new WeakSet<object>();
export function markLocalCoder<T extends CodingAgent>(enabled: boolean, agent: T): T { if (enabled) localCoders.add(agent); return agent; }

/** Queues the compaction round for a session; null when this engine is not the local coder (the caller says it cannot compact). */
export function queueLocalCompaction(agent: CodingAgent, submit: (message: string) => unknown): { message: string } | null {
  if (!localCoders.has(agent)) return null;
  submit(LOCAL_COMPACT_REQUEST);
  return { message: "Compacting. Older steps are being summarized; the thread shows when it is done." };
}
