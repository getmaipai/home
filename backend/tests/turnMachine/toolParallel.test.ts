// PARALLEL-TOOLS-01: one model turn's several tool calls. Read-only calls run together (at most four), anything that changes
// something runs alone in order, results read back in the model's call order, and one failing call never fails the others.
import { describe, expect, test, spyOn } from "bun:test";
import { toolNode } from "@/lib/turnMachine/nodes/tool";
import type { TurnState, ActionProposal } from "@/lib/turnMachine/contract";
import * as plugins from "@/lib/plugins";

const STATE = { turnId: "t", conversationId: "c", surface: "chat", actor: { displayName: "Sage", role: "adult", birthdate: null }, outcomes: [] } as unknown as TurnState;
const SIGNAL = new AbortController().signal;
const call = (tool: string, id: string, kind: ActionProposal["kind"] = "read_only"): ActionProposal => ({ kind, request: { tool, args: { id }, callId: id } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeTools(opts: { ms?: number; fail?: Set<string>; empty?: Set<string> } = {}) {
  const log: string[] = [];
  let active = 0;
  let most = 0;
  const spy = spyOn(plugins, "runPlugin").mockImplementation((async (tool: string, _actor: unknown, args: { id: string }) => {
    active += 1; most = Math.max(most, active); log.push(`start ${args.id}`);
    await sleep(opts.ms ?? 200);
    active -= 1; log.push(`end ${args.id}`);
    if (opts.fail?.has(args.id)) throw new Error("boom");
    if (opts.empty?.has(args.id)) return { ok: true, value: {} };
    return { ok: true, value: { reply: { text: `ok ${tool} ${args.id}` }, actions: [] } };
  }) as never);
  const manifest = spyOn(plugins, "loadManifestOnly").mockReturnValue({ ok: true, value: { id: "x" } } as never);
  return { log, most: () => most, done: () => { spy.mockRestore(); manifest.mockRestore(); } };
}

describe("toolNode: several calls in one model turn", () => {
  test("two 200 ms read-only calls overlap", async () => {
    const t = fakeTools();
    try {
      const started = Date.now();
      const { output } = await toolNode(STATE, { proposals: [call("alpha", "a"), call("beta", "b")] }, SIGNAL);
      expect(Date.now() - started).toBeLessThan(350);
      expect(t.most()).toBe(2);
      expect(output.outcomes.map((o) => o.callId)).toEqual(["a", "b"]);
    } finally { t.done(); }
  });

  test("results and wire events keep the model's call order, whichever finishes first", async () => {
    const t = fakeTools({ ms: 10 });
    const spy = spyOn(plugins, "runPlugin").mockImplementation((async (_tool: string, _a: unknown, args: { id: string }) => {
      await sleep(args.id === "a" ? 80 : 5);
      return { ok: true, value: { reply: { text: `ok ${args.id}` }, actions: [] } };
    }) as never);
    try {
      const { output } = await toolNode(STATE, { proposals: [call("alpha", "a"), call("beta", "b"), call("gamma", "c")] }, SIGNAL);
      expect(output.outcomes.map((o) => o.callId)).toEqual(["a", "b", "c"]);
      expect(output.toolEvents.filter((e) => e.t === "tool_result").map((e) => (e as { call_id: string }).call_id)).toEqual(["a", "b", "c"]);
      expect(output.toolEvents.map((e) => e.t)).toEqual(["tool_call", "tool_result", "tool_call", "tool_result", "tool_call", "tool_result"]);
    } finally { spy.mockRestore(); t.done(); }
  });

  test("a side-effecting call runs alone and in order between reads", async () => {
    const t = fakeTools({ ms: 30 });
    try {
      const { output } = await toolNode(STATE, { proposals: [call("alpha", "r1"), call("beta", "r2"), call("gamma", "w1", "side_effecting"), call("delta", "w2", "side_effecting"), call("eps", "r3")] }, SIGNAL);
      expect(output.outcomes.map((o) => o.callId)).toEqual(["r1", "r2", "w1", "w2", "r3"]);
      expect(t.log.indexOf("start w1")).toBeGreaterThan(t.log.indexOf("end r1"));
      expect(t.log.indexOf("start w1")).toBeGreaterThan(t.log.indexOf("end r2"));
      expect(t.log.indexOf("start w2")).toBeGreaterThan(t.log.indexOf("end w1"));
      expect(t.log.indexOf("start r3")).toBeGreaterThan(t.log.indexOf("end w2"));
    } finally { t.done(); }
  });

  test("a proposal with no read-only declaration is treated as side-effecting", async () => {
    const t = fakeTools({ ms: 20 });
    try {
      const bare = (id: string) => ({ request: { tool: "alpha", args: { id }, callId: id } }) as unknown as ActionProposal;
      await toolNode(STATE, { proposals: [bare("a"), bare("b")] }, SIGNAL);
      expect(t.most()).toBe(1);
    } finally { t.done(); }
  });

  test("one throwing read-only call becomes a failed outcome; the others still answer", async () => {
    const t = fakeTools({ ms: 20, fail: new Set(["b"]) });
    try {
      const { output } = await toolNode(STATE, { proposals: [call("alpha", "a"), call("beta", "b"), call("gamma", "c")] }, SIGNAL);
      expect(output.outcomes.map((o) => [o.callId, o.status])).toEqual([["a", "succeeded"], ["b", "failed"], ["c", "succeeded"]]);
      expect(output.toolEvents.filter((e) => e.t === "tool_error").map((e) => (e as { call_id: string }).call_id)).toEqual(["b"]);
    } finally { t.done(); }
  });

  test("never more than four read-only calls at once", async () => {
    const t = fakeTools({ ms: 30 });
    try {
      const { output } = await toolNode(STATE, { proposals: ["a", "b", "c", "d", "e", "f", "g"].map((id) => call(`tool-${id}`, id)) }, SIGNAL);
      expect(t.most()).toBe(4);
      expect(output.outcomes.map((o) => o.callId)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
    } finally { t.done(); }
  });

  test("outcomes carry the same audit fields as a serial run", async () => {
    const t = fakeTools({ ms: 5 });
    try {
      const { output } = await toolNode(STATE, { proposals: [call("alpha", "a"), call("beta", "b")] }, SIGNAL);
      for (const o of output.outcomes) {
        expect(o.via).toBe("tool_call");
        expect(o.status).toBe("succeeded");
        expect(o.args).toEqual({ id: o.callId });
        expect(typeof o.durationMs).toBe("number");
      }
    } finally { t.done(); }
  });

  test("a single call takes the same path and an empty {} reply is no crash", async () => {
    const t = fakeTools({ ms: 5, empty: new Set(["a"]) });
    try {
      const { output } = await toolNode(STATE, { proposals: [call("alpha", "a")] }, SIGNAL);
      expect(output.outcomes.length).toBe(1);
      expect(output.outcomes[0]?.status).toBe("succeeded");
      expect(output.toolEvents.map((e) => e.t)).toEqual(["tool_call", "tool_result"]);
      expect((await toolNode(STATE, { proposals: [] }, SIGNAL)).output.outcomes).toEqual([]);
    } finally { t.done(); }
  });
});
