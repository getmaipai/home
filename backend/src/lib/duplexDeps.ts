// Bridges the duplex socket session onto Home's turn pipeline so a full-
// duplex conversation runs through the same safety, child gates and
// memory as every other surface.
import { runTurnNextStream } from "@/lib/turnMachine/turnNext";
import { makeSynthesizer, makeTranscriber } from "@/lib/duplexSpeech";
import type { DuplexDeps } from "@/lib/duplexSession";
import type { PersonRow } from "@/types";

type RunTurn = typeof runTurnNextStream;

/** Splits completed sentences out of a token stream: a sentence ends after
 * . ! ? followed by whitespace. The remainder is yielded at the end. */
export function splitSentences(chunks: AsyncGenerator<string>): AsyncGenerator<string> {
  return (async function* () {
    let buffer = "";
    for await (const chunk of chunks) {
      buffer += chunk;
      let index = 0;
      while (index < buffer.length) {
        const char = buffer[index];
        if (char !== "." && char !== "!" && char !== "?") {
          index += 1;
          continue;
        }
        // A sentence boundary needs whitespace (or the end) after the mark.
        let next = index + 1;
        while (buffer[next] === " " || buffer[next] === "\t" || buffer[next] === "\n") next += 1;
        if (next >= buffer.length) break;
        // A decimal point (3.50) is not a sentence end.
        if (char === "." && isDigit(buffer[index - 1]) && isDigit(buffer[next])) {
          index += 1;
          continue;
        }
        yield buffer.slice(0, next);
        buffer = buffer.slice(next);
        index = 0;
      }
    }
    const rest = buffer.trim();
    if (rest) yield rest;
  })();
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

export function makeDuplexDeps(actor: PersonRow, runTurn: RunTurn = runTurnNextStream): DuplexDeps {
  const speech = makeTranscriber();
  const synthesize = makeSynthesizer();
  let conversationId: string | undefined;

  async function* reply(
    text: string,
    _history: { role: "user" | "assistant"; text: string }[] = [],
  ): AsyncIterable<string> {
    const result = await runTurn(actor, "robot", text, { spoken: true, conversationId });
    if (!result.ok) {
      yield "I could not answer that. Please try again.";
      return;
    }
    if (result.kind === "immediate") {
      conversationId = result.value.conversation_id;
      yield result.value.reply.text;
      return;
    }
    conversationId = result.conversationId;
    for await (const sentence of splitSentences(result.tokens)) {
      yield sentence;
    }
  }

  return {
    transcribe: speech,
    reply,
    synthesize,
    now: () => Date.now() / 1000,
  };
}