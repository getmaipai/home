import { describe, expect, test } from "bun:test";
import { makeDuplexDeps, splitSentences } from "@/lib/duplexDeps";
import { StreamSafetyRefusal } from "@/lib/turnShared";

const actor = { id: "person-sage" } as never;
// speakerAgeBand() falls back to the child band for this fixture.
const SAFETY_LINE = "I can't talk about that one, so let's pick something else.";

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

type Call = { surface: string; text: string; opts: Record<string, unknown> };

describe("makeDuplexDeps", () => {
  test("runs the turn on the robot surface with spoken true", async () => {
    const calls: Call[] = [];
    const fakeRunTurn = (a: unknown, surface: string, text: string, opts: Record<string, unknown>) => {
      calls.push({ surface, text, opts });
      return Promise.resolve({
        ok: true,
        kind: "immediate",
        value: { reply: { text: "Hello there." }, conversation_id: "conv-1" },
      });
    };
    const deps = makeDuplexDeps(actor, fakeRunTurn as never);

    expect(await collect(deps.reply("hi", []))).toEqual(["Hello there."]);
    expect(calls[0]).toEqual({ surface: "robot", text: "hi", opts: { spoken: true, conversationId: undefined } });
  });

  test("yields a fallback when the turn is not ok", async () => {
    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    expect(await collect(deps.reply("hi", []))).toEqual(["I could not answer that. Please try again."]);
  });

  test("collects streamed tokens into whole sentences and remembers the conversation", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const deps = makeDuplexDeps(actor, ((_a: unknown, _s: string, _t: string, opts: Record<string, unknown>) => {
      seen.push(opts);
      async function* tokens() {
        yield "First one. Second ";
        yield "one! Third?";
      }
      return Promise.resolve({
        ok: true,
        kind: "stream",
        conversationId: "conv-2",
        tokens: tokens(),
        finalize: () => ({ text: "logged" }),
      }) as never;
    }) as never);

    expect(await collect(deps.reply("tell me a story", []))).toEqual([
      "First one. ",
      "Second one! ",
      "Third?",
    ]);
    // The second turn carries the conversation id from the first.
    await collect(deps.reply("again", []));
    expect(seen[1]?.conversationId).toBe("conv-2");
  });

  test("finalizes once with the full text and the stream outcome on a normal end", async () => {
    const calls: Array<{ replyText: string; outcome: unknown }> = [];
    const deps = makeDuplexDeps(actor, (() => {
      async function* tokens() {
        yield "One. Two";
        yield ". Done.";
        return { resolved: "value" };
      }
      return Promise.resolve({
        ok: true,
        kind: "stream",
        conversationId: "conv-3",
        tokens: tokens(),
        finalize: (replyText: string, outcome?: unknown) => {
          calls.push({ replyText, outcome });
          return { text: replyText };
        },
      });
    }) as never);

    expect(await collect(deps.reply("hi", []))).toEqual(["One. ", "Two. ", "Done."]);
    expect(calls).toEqual([{ replyText: "One. Two. Done.", outcome: { resolved: "value" } }]);
  });

  test("finalizes with the safety result and yields the refusal line when the stream refuses", async () => {
    const safety = {
      flagged: true,
      categories: ["harmful_request"] as ("harmful_request")[],
      action: "refuse" as const,
      notify_parent: false,
      matched_signals: [] as string[],
      checked_at: "2026-01-01T00:00:00.000Z",
    };
    const calls: Array<{ replyText: string; outcome: unknown }> = [];
    const deps = makeDuplexDeps(actor, (() => {
      async function* tokens() {
        yield "Here is the start. More to come";
        throw new StreamSafetyRefusal(safety);
      }
      return Promise.resolve({
        ok: true,
        kind: "stream",
        conversationId: "conv-4",
        tokens: tokens(),
        finalize: (replyText: string, outcome?: unknown) => {
          calls.push({ replyText, outcome });
          return { text: replyText };
        },
      });
    }) as never);

    const chunks = await collect(deps.reply("hi", []));
    expect(chunks).toEqual(["Here is the start. ", SAFETY_LINE]);
    expect(calls).toEqual([{ replyText: "Here is the start.", outcome: safety }]);
  });

  test("finalizes what was released and yields a retry line on any other error", async () => {
    const calls: Array<{ replyText: string; outcome: unknown }> = [];
    const deps = makeDuplexDeps(actor, (() => {
      async function* tokens() {
        yield "Half a thought. Still going";
        throw new Error("engine dropped the socket");
      }
      return Promise.resolve({
        ok: true,
        kind: "stream",
        conversationId: "conv-5",
        tokens: tokens(),
        finalize: (replyText: string, outcome?: unknown) => {
          calls.push({ replyText, outcome });
          return { text: replyText };
        },
      });
    }) as never);

    expect(await collect(deps.reply("hi", []))).toEqual([
      "Half a thought. ",
      "I could not finish that answer. Please try again.",
    ]);
    expect(calls).toEqual([{ replyText: "Half a thought.", outcome: undefined }]);
  });

  test("finalizes the text yielded so far when the consumer stops early", async () => {
    const calls: Array<{ replyText: string; outcome: unknown }> = [];
    const deps = makeDuplexDeps(actor, (() => {
      async function* tokens() {
        yield "First part. ";
        yield "Second part. ";
        yield "Third part.";
        return undefined;
      }
      return Promise.resolve({
        ok: true,
        kind: "stream",
        conversationId: "conv-6",
        tokens: tokens(),
        finalize: (replyText: string, outcome?: unknown) => {
          calls.push({ replyText, outcome });
          return { text: replyText };
        },
      });
    }) as never);

    const iterator = deps.reply("hi", [])[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toBe("First part. ");
    await iterator.return?.(undefined);
    expect(calls).toEqual([{ replyText: "First part.", outcome: undefined }]);
  });

  test("now() returns seconds", () => {
    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    const before = Date.now() / 1000;
    expect(deps.now()).toBeGreaterThanOrEqual(before - 1);
    expect(deps.now()).toBeLessThan(before + 60);
  });
});

describe("splitSentences", () => {
  test("splits after . ! ? followed by space and yields the remainder", async () => {
    async function* chunks() {
      yield "One. Two! Three?\nFour";
    }
    expect(await collect(splitSentences(chunks()))).toEqual(["One. ", "Two! ", "Three?\n", "Four"]);
  });

  test("leaves decimals alone", async () => {
    async function* chunks() {
      yield "It costs 3.50 dollars.";
    }
    expect(await collect(splitSentences(chunks()))).toEqual(["It costs 3.50 dollars."]);
  });
});