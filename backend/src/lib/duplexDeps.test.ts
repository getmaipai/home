import { describe, expect, test } from "bun:test";
import { makeDuplexDeps, splitSentences } from "@/lib/duplexDeps";

const actor = { id: "person-sage" } as never;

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
      return Promise.resolve({ ok: true, kind: "stream", conversationId: "conv-2", tokens: tokens() }) as never;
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