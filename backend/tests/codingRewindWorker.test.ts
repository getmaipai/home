// CODE-REWIND-02 (docs/design/code-rewind-fork-2026-12-26.md): the local coder (Pi) keeps its own history and resumes it with --continue. After a rewind, and again after Undo,
// the next turn must start a fresh Pi history seeded from the hub's visible thread (the one hidden-turn rule in codingTranscript.ts), so the worker never sees a rewound turn.
// A fork's first turn starts fresh too, with only the thread up to the fork point. Outside agents (Claude Code, Codex) are not offered rewind.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { CODE_AGENT_MANIFEST, createPiAgent } from "@/lib/codingPi";
import { listCodingMessages } from "@/lib/codingTranscript";
import { setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import { forkFromMessage, rewindToMessage, undoRewind } from "@/lib/codingRewind";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { input, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());
async function* play(chunks: ExecChunk[]) { for (const c of chunks) yield c; }

type Round = { sessionId: string; message: string; historyDir: string; continued: string };
/** A sandbox that records every Pi round (what the worker is told and which history it resumes) and answers every other shell read with nothing. */
function recordingSandbox(rounds: Round[]): ExecSandbox {
  return {
    start: async () => undefined, stop: async () => undefined, destroy: async () => undefined,
    snapshot: async () => ({ id: "snap-1", files: 0 }), restoreCheckpoint: async () => undefined,
    exec: (i: ExecInput) => {
      if (i.argv[0] === "sh" && i.argv[3] === "pi") { rounds.push({ sessionId: i.sessionId, message: String(i.argv[4]), historyDir: i.env?.PI_SESSION_DIR ?? "", continued: i.env?.PI_CONTINUE ?? "" }); return play([{ stream: "stdout", text: `${JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } })}\n` }, { exit: 0 }]); }
      if (i.argv[0] === "pi" && i.argv[1] === "--version") return play([{ stream: "stdout", text: `${CODE_AGENT_MANIFEST.pi}\n` }, { exit: 0 }]); // the worker refuses an unverified Pi build
      return play([{ exit: 0 }]);
    },
  };
}
const deps = (sandbox: ExecSandbox) => ({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "k" });

async function setup(over: object = {}) {
  rig = startRig(); const rounds: Round[] = []; const sandbox = recordingSandbox(rounds);
  setCodingRuntime({ agent: createPiAgent(deps(sandbox)), sandbox });
  const me = owner(); const session = createCodingSession(me, input(over) as never);
  const send = async (sid: string, text: string) => { const t = submitTurn(me, sid, text); await turnFinished(t.turn_id); await settled(); return listCodingMessages(me.id, sid).filter((m) => m.role === "user").find((m) => m.parts.some((p) => p.type === "text" && p.text === text))!; };
  return { me, session, rounds, send };
}
const last = (r: Round[]) => r[r.length - 1]!;

describe("the local coder starts clean after a rewind (CODE-REWIND-02)", () => {
  test("after a rewind the next turn does not carry the rewound turn; after Undo it is back; later turns continue the new history", async () => {
    const { me, session, rounds, send } = await setup();
    await send(session.id, "first: plan the thermostat page");
    const m2 = await send(session.id, "second: the PINEAPPLE detour");
    expect(last(rounds).continued).toBe("--continue"); const oldHistory = last(rounds).historyDir;
    const rw = await rewindToMessage(me, session.id, m2.id, { confirm: true });
    await send(session.id, "third: back on track");
    const afterRewind = last(rounds);
    expect(afterRewind.message).toContain("plan the thermostat page"); expect(afterRewind.message).not.toContain("PINEAPPLE");
    expect(afterRewind.continued).toBe(""); expect(afterRewind.historyDir).not.toBe(oldHistory); // a fresh Pi history, not the old file resumed
    await send(session.id, "fourth: keep going");
    expect(last(rounds).continued).toBe("--continue"); expect(last(rounds).historyDir).toBe(afterRewind.historyDir); expect(last(rounds).message).not.toContain("PINEAPPLE");
    // Undo only works before the next message, so rewind and undo again on a clean pair.
    const m5 = await send(session.id, "fifth: another detour about MANGO");
    const rw2 = await rewindToMessage(me, session.id, m5.id, { confirm: true });
    await undoRewind(me, session.id, rw2.marker_id, { confirm: true });
    await send(session.id, "sixth: after the undo");
    expect(last(rounds).message).toContain("MANGO"); expect(last(rounds).continued).toBe(""); expect(last(rounds).historyDir).not.toBe(afterRewind.historyDir);
    expect(rw.marker_id).toBeTruthy();
  });
  test("a fork's first turn starts a fresh history with only the thread up to the fork point", async () => {
    const { me, session, rounds, send } = await setup();
    await send(session.id, "first: plan the thermostat page");
    const m2 = await send(session.id, "second: the PINEAPPLE detour");
    const fork = await forkFromMessage(me, session.id, m2.id, { confirm: true });
    await send(fork.session_id, "forked: new direction");
    const round = last(rounds);
    expect(round.sessionId).toBe(fork.session_id);
    expect(round.message).toContain("plan the thermostat page"); expect(round.message).not.toContain("PINEAPPLE");
    expect(round.continued).toBe("");
    await send(fork.session_id, "forked again");
    expect(last(rounds).continued).toBe("--continue");
  });
  test("an outside agent session is not offered rewind", async () => {
    const { me, session, send } = await setup();
    const m1 = await send(session.id, "first");
    db.update(codingSessions).set({ worker: "codex" }).where(eq(codingSessions.id, session.id)).run();
    await expect(rewindToMessage(me, session.id, m1.id, { confirm: true })).rejects.toThrow(/local coder/);
    await expect(forkFromMessage(me, session.id, m1.id, { confirm: true })).rejects.toThrow(/local coder/);
  });
});
