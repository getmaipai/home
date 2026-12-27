import { describe, expect, test } from "bun:test";
import { makeDuplexDeps, runTargetSearch, splitSentences } from "@/lib/duplexDeps";
import { StreamSafetyRefusal } from "@/lib/turnShared";
import { VISUAL_SEEK_WAIT_MS } from "@/lib/robotVision";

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
  test("target search uses relative positions, waits for each move, and holds at a structured hit", async () => {
    let head = 0;
    let body = 0;
    let held = false;
    const commands: Array<{ name: string }> = [];
    const views: number[] = [];
    const found = await runTargetSearch("look at the tv", (message) => {
      if (message instanceof Uint8Array || message.type !== "command") return;
      commands.push({ name: message.name });
      if (message.name === "look_direction") head = Math.max(-45, Math.min(45, head + message.yaw_deg));
      if (message.name === "turn") body += message.yaw_deg;
      if (message.name === "hold_still") held = true;
    }, () => false, "test-robot", async () => {
      views.push(body + head);
      // The camera sees the requested object only from the right position.
      return { text: "A television is visible.", waitedMs: 1 };
    }, () => ({ look: { objects: views.at(-1) === 45 ? [{ label: "tv" }] : [] } }));
    expect(found).toBe(true);
    expect(views).toEqual([-45, 0, 45]);
    expect(commands.at(-1)?.name).toBe("hold_still");
    expect(held).toBe(true);
    expect(commands.some((command) => command.name === "seek")).toBe(false);
  }, 15_000);

  test("a second request checks the remembered direction first; a moved target is swept and updates its bearing", async () => {
    const pose = { heading: 0, origin: 0 };
    let remembered: number | null = null;
    let objectAt = 45;
    const views: number[] = [];
    const move = (message: import("@/lib/duplexSession").DuplexMessage) => {
      if (message instanceof Uint8Array || message.type !== "command") return;
      if (message.name === "look_direction") pose.heading += message.yaw_deg;
      if (message.name === "turn") pose.heading += message.yaw_deg;
      pose.heading = ((pose.heading + 180) % 360 + 360) % 360 - 180;
    };
    const run = () => runTargetSearch("turn to the tv", move, () => false, "test-robot", async () => ({ text: "A television is visible.", waitedMs: 1 }), () => {
      views.push(pose.heading);
      return { look: { objects: pose.heading === objectAt ? [{ label: "tv" }] : [] } };
    }, { pose, bearing: () => remembered, found: (bearing) => { remembered = bearing; } });
    expect(await run()).toBe(true);
    expect(Number(remembered)).toBe(45);
    views.length = 0;
    objectAt = -45;
    expect(await run()).toBe(true);
    expect(views[0]).toBe(45);
    expect(views).toContain(-45);
    expect(Number(remembered)).toBe(-45);
  }, 15_000);

  test("caption negation and a missing picture do not count as a target", async () => {
    let index = 0;
    const found = await runTargetSearch("look at the tv", () => {}, () => false, "test-robot", async () => ({ text: index++ === 0 ? "No, I don't see a tv." : "I have no picture of the room right now, so I am still looking.", waitedMs: 1 }), () => ({ look: { objects: [] } }));
    expect(found).toBe(false);
  }, 15_000);

  test("visual seek wait covers the robot's ten-second search window", () => {
    expect(VISUAL_SEEK_WAIT_MS).toBe(12_000);
  });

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

describe("speculative start on the duplex path (owner-approved 2026-12-20)", () => {
  type Run = { text: string; opts: Record<string, unknown>; released: boolean };
  /** A fake turn whose model starts at once: it queues its tokens as soon as it is pulled and notes whether its hold ever came true. */
  function fakeTurn(extra: Record<string, unknown> = {}) {
    const runs: Run[] = [];
    const run = ((_a: unknown, _s: string, text: string, opts: Record<string, unknown>) => {
      const entry: Run = { text, opts, released: false };
      runs.push(entry);
      void (opts.speculation as { confirmed: Promise<boolean> } | undefined)?.confirmed.then((ok) => { entry.released = ok; });
      async function* tokens() { yield "It is half past two. "; yield "Enjoy the afternoon."; return { done: true }; }
      return Promise.resolve({ ok: true, kind: "stream", conversationId: "conv-s", signal: { target: "chat", repair: "none" }, cueSuppressed: false, tokens: tokens(), finalize: () => ({}), ...extra }) as never;
    }) as never;
    return { runs, run };
  }
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

  test("an edge partial starts one held run and the same final words use it: one turn in all, released on the final", async () => {
    const { runs, run } = fakeTurn();
    const deps = makeDuplexDeps(actor, run);
    deps.edge?.("what time is it", undefined);
    await settle();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.opts.speculation).toBeDefined();
    expect(runs[0]?.released).toBe(false);
    expect(await collect(deps.reply("what time is it", []))).toEqual(["It is half past two. ", "Enjoy the afternoon."]);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.released).toBe(true);
  });

  test("different final words discard the held run and start an ordinary turn", async () => {
    const { runs, run } = fakeTurn();
    const deps = makeDuplexDeps(actor, run);
    deps.edge?.("what time is it", undefined);
    await settle();
    await collect(deps.reply("what time is it in Paris", []));
    expect(runs.map((r) => r.text)).toEqual(["what time is it", "what time is it in Paris"]);
    expect(runs[0]?.released).toBe(false);
    expect(runs[1]?.opts.speculation).toBeUndefined();
  });

  test("a crisis, repair or hub-target turn is never held: it is dropped and the final starts an ordinary turn", async () => {
    for (const extra of [{ cueSuppressed: true }, { signal: { target: "chat", repair: "again" } }, { signal: { target: "hub", repair: "none" } }]) {
      const { runs, run } = fakeTurn(extra);
      const deps = makeDuplexDeps(actor, run);
      deps.edge?.("what time is it", undefined);
      await settle();
      await collect(deps.reply("what time is it", []));
      expect(runs).toHaveLength(2);
      expect(runs[0]?.released).toBe(false);
    }
  });

  test("a held run that failed to start, or an answer to an offer, never replaces the ordinary turn", async () => {
    const calls: string[] = [];
    const deps = makeDuplexDeps(actor, ((_a: unknown, _s: string, text: string, opts: Record<string, unknown>) => {
      calls.push(opts.speculation ? "held" : "plain");
      return Promise.resolve(opts.speculation ? { ok: false } : { ok: true, kind: "immediate", value: { reply: { text: "Fine." }, conversation_id: "c" } }) as never;
    }) as never);
    deps.edge?.("hello there", undefined);
    await settle();
    expect(await collect(deps.reply("hello there", []))).toEqual(["Fine."]);
    expect(calls).toEqual(["held", "plain"]);
  });

  test("a held stream that fails ends in the same failure line an ordinary turn gives", async () => {
    const deps = makeDuplexDeps(actor, (() => {
      async function* tokens() { yield "Start. "; throw new Error("engine went away"); }
      return Promise.resolve({ ok: true, kind: "stream", conversationId: "c", signal: { target: "chat", repair: "none" }, cueSuppressed: false, tokens: tokens(), finalize: () => ({}) }) as never;
    }) as never);
    deps.edge?.("tell me more", undefined);
    await settle();
    expect(await collect(deps.reply("tell me more", []))).toEqual(["I could not finish that answer. Please try again."]);
  });
});
