// An approval holds the hub agent's own call: the agent extension asks over the coding gateway with the session's key, and the same round carries on.
import { afterEach, describe, expect, test } from "bun:test";
import { app } from "@/app";
import { createSessionKey } from "@/lib/apiKeys";
import { answerHostRequest, createTurnHost } from "@/lib/codingBridge";
import { askRound, openAskRound } from "@/lib/codingApprovalWait";
import { createPiAgent, MAX_APPROVAL_ASKS } from "@/lib/codingPi";
import { createCodingSession } from "@/lib/codingSessions";
import { listCodingMessages } from "@/lib/codingTranscript";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { input, owner, startRig, isVersionCheck, versionReply } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

const ask = (key: string, body: object) => app.request(new URL("http://127.0.0.1/code/v1/approvals"), { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 5000 }) } });
const line = (v: unknown): ExecChunk => ({ stream: "stdout", text: JSON.stringify(v) + "\n" });
const card = (personId: string, sessionId: string) => listCodingMessages(personId, sessionId).flatMap((m) => m.parts).find((p) => p.type === "approval") as any;
const until = async <T>(read: () => T | undefined): Promise<T> => { for (let i = 0; i < 200; i++) { const got = read(); if (got) return got; await Bun.sleep(5); } throw new Error("nothing arrived"); };

/** Runs one Pi turn whose round is `play`: it gets the session key the agent was given, like the extension does. */
async function turn(mode: "ask" | "auto_edit", play: (i: ExecInput, key: string) => AsyncIterable<ExecChunk>) {
  rig = startRig();
  const person = owner();
  const session = createCodingSession(person, input({ mode, confirm: "allow" }));
  const rounds: ExecInput[] = [];
  const sandbox: ExecSandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "s", files: 0 }), restoreCheckpoint: async () => undefined,
    exec: (i) => { if (isVersionCheck(i)) return versionReply(); if (i.argv[0] !== "sh") return (async function* () { yield { stream: "stdout" as const, text: "old text" }; yield { exit: 0 }; })(); rounds.push(i); return play(i, i.env!.MAIPAI_KEY!); } };
  const agent = createPiAgent({ sandbox, gatewayUrl: () => "http://192.0.2.1:8888/code/v1", canMintKeys: () => true, sessionKey: async () => createSessionKey(person, session.id, 60_000) });
  const signal = new AbortController().signal;
  const done = agent.runTurn({ sessionId: session.id, turnId: "t", tier: "standard", message: "go", signal, host: createTurnHost({ sessionId: session.id, personId: person.id, signal }) });
  return { person, session, rounds, done };
}

describe("the agent's own call waits for the answer", () => {
  test("allow lets the same round carry on, with no second round", async () => {
    let reply: any;
    const run = await turn("ask", async function* (i, key) {
      expect(JSON.parse(i.env!.MAIPAI_APPROVAL!).wait).toBe(true);
      const body = { id: "a1", tool: "edit", path: "/workspace/a.txt", change: { kind: "edit", complete: true, edits: [{ before: "one", after: "two" }] } };
      do reply = await (await ask(key, body)).json(); while (reply.state === "pending");
      yield { exit: 0 };
    });
    const held = await until(() => card(run.person.id, run.session.id));
    expect(held.change).toEqual({ kind: "edit", complete: true, edits: [{ before: "one", after: "two" }] });
    answerHostRequest(run.person, run.session.id, held.request_id, "allow");
    await run.done;
    expect(reply).toEqual({ state: "answered", answer: "allow" });
    expect(run.rounds.length).toBe(1);
  });

  test("a change that is not whole cannot be allowed, and the person's words go back to the agent", async () => {
    let reply: any;
    const run = await turn("ask", async function* (_i, key) {
      const body = { id: "a1", tool: "bash", command: "find . -delete", change: { kind: "delete", complete: false } };
      do reply = await (await ask(key, body)).json(); while (reply.state === "pending");
      yield { exit: 0 };
    });
    const held = await until(() => card(run.person.id, run.session.id));
    expect(held.session_scope).toBeUndefined();
    expect(() => answerHostRequest(run.person, run.session.id, held.request_id, "allow")).toThrow(/cannot be shown in full/);
    answerHostRequest(run.person, run.session.id, held.request_id, "deny", "once", "move them to trash/");
    await run.done;
    expect(reply).toEqual({ state: "answered", answer: "deny", instead: "move them to trash/" });
    expect(card(run.person.id, run.session.id)).toMatchObject({ status: "denied", instead: "move them to trash/" });
  });

  test("an ask still open when the round ends is closed", async () => {
    const run = await turn("ask", async function* (_i, key) {
      void ask(key, { id: "a1", tool: "bash", command: "make" });
      await until(() => card(run.person.id, run.session.id));
      yield { exit: 0 };
    });
    await run.done;
    expect(card(run.person.id, run.session.id).status).toBe("denied");
  });

  test("with no round running there is nothing to ask", async () => {
    rig = startRig();
    const person = owner();
    const session = createCodingSession(person, input());
    const res = await ask(createSessionKey(person, session.id, 60_000), { id: "a1", tool: "bash", command: "make" });
    expect(res.status).toBe(409);
  });

  test("asks that make no card do not use up the turn's card limit", async () => {
    let reply: any;
    const run = await turn("ask", async function* (_i, key) {
      for (let n = 0; n <= MAX_APPROVAL_ASKS; n++) await ask(key, { id: `r${n}`, tool: "bash", command: "ls" });
      do reply = await (await ask(key, { id: "w", tool: "bash", command: "make" })).json(); while (reply.state === "pending");
      yield { exit: 0 };
    });
    const held = await until(() => card(run.person.id, run.session.id));
    answerHostRequest(run.person, run.session.id, held.request_id, "allow");
    await run.done;
    expect(reply).toEqual({ state: "answered", answer: "allow" });
  });

  test("past the card limit no more cards are made, and a read-only command still runs", async () => {
    const replies: any[] = [];
    const run = await turn("ask", async function* (_i, key) {
      for (let n = 0; n <= MAX_APPROVAL_ASKS; n++) { let reply: any; do reply = await (await ask(key, { id: `w${n}`, tool: "bash", command: `make t${n}` })).json(); while (reply.state === "pending"); replies.push(reply); }
      replies.push(await (await ask(key, { id: "r", tool: "bash", command: "ls" })).json());
      yield { exit: 0 };
    });
    const cards = () => listCodingMessages(run.person.id, run.session.id).flatMap((m) => m.parts).filter((p) => p.type === "approval") as any[];
    for (let n = 0; n < MAX_APPROVAL_ASKS; n++) { const open = await until(() => cards().find((c) => c.status === "pending")); answerHostRequest(run.person, run.session.id, open.request_id, "deny"); }
    await run.done;
    expect(cards()).toHaveLength(MAX_APPROVAL_ASKS);
    expect(replies.at(-2).answer).toBe("deny");
    expect(replies.at(-1).answer).toBe("allow");
  });

  test("Ask mode runs a read-only command with no card", async () => {
    let reply: any;
    const run = await turn("ask", async function* (_i, key) {
      reply = await (await ask(key, { id: "a1", tool: "bash", command: "git status && ls -la src" })).json();
      yield { exit: 0 };
    });
    await run.done;
    expect(reply).toEqual({ state: "answered", answer: "allow" });
    expect(card(run.person.id, run.session.id)).toBeUndefined();
  });
});

describe("an older agent that can only block and run again", () => {
  const blocked = (tool: string, args: object, payload: object) => line({ type: "tool_execution_end", toolName: tool, args, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool, ...payload })}` }] } });
  const cardFor = async (tool: string, args: object, payload: object) => {
    let round = 0;
    const run = await turn("ask", async function* () { if (!round++) yield blocked(tool, args, payload); yield { exit: 0 }; });
    const held = await until(() => card(run.person.id, run.session.id));
    answerHostRequest(run.person, run.session.id, held.request_id, "deny");
    await run.done;
    return held;
  };
  test("an edit shows its old and new text", async () => {
    expect((await cardFor("edit", { path: "a", edits: [{ oldText: "one", newText: "two" }] }, { path: "/workspace/a" })).change).toEqual({ kind: "edit", complete: true, edits: [{ before: "one", after: "two" }] });
  });
  test("a write shows the file it replaces", async () => {
    expect((await cardFor("write", { path: "a", content: "new text" }, { path: "/workspace/a" })).change).toEqual({ kind: "write", complete: true, edits: [{ before: "old text", after: "new text" }] });
  });
  test("a delete cannot be listed, so it is not whole", async () => {
    expect((await cardFor("bash", { command: "rm -rf build" }, { command: "rm -rf build" })).change).toEqual({ kind: "delete", complete: false });
  });
});

test("a reused call id with a different command is asked again", async () => {
  const seen: string[] = [];
  const close = openAskRound("reused-id", async (a) => { seen.push(a.command!); return { answer: seen.length === 1 ? "allow" : "deny" }; });
  expect(await askRound("reused-id", { id: "call_0", tool: "bash", command: "bun add x" })).toEqual({ state: "answered", answer: "allow" });
  expect(await askRound("reused-id", { id: "call_0", tool: "bash", command: "rm -rf data" })).toEqual({ state: "answered", answer: "deny" });
  expect(seen).toEqual(["bun add x", "rm -rf data"]);
  close();
});
