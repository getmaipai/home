// A test rig for the robot's spoken path: the real duplex session and the real addressed gate on a robot device, with fake speech-to-text, a fake
// model turn and a fake voice. `say(line)` feeds one spoken line and returns how its turn ended (the one TURN-LINE-01 record). Test files only.
import { spyOn } from "bun:test";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { createDuplexSession, type DuplexDeps, type DuplexMessage } from "@/lib/duplexSession";
import type { TurnRecord } from "@/lib/duplexTurnLine";
import { getHouseholdSettingValue, setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

// A rig fakes the Stack client and turns the duplex setting on for the whole test process; bun shares both with every later file in the same
// shard, so the last open rig puts them back (stackSelfHeal and imaging tests read the real fixture client and failed after a rig file).
let liveRigs = 0;
let restoreStack: (() => void) | null = null;
let priorDuplex: unknown;
let rigs = 0; // the addressed gate keeps its follow-up window per device, so every rig gets a robot of its own
export const RIG_NAME = "Rivet";
const owner = { id: "person-marlow", role: "owner", displayName: "Marlow" } as PersonRow;
const SAMPLE_RATE = 16000;
const frame = (): Int16Array => new Int16Array(320).fill(4000);
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
export type SttEvent = { type: "speechStart" } | { type: "speechEnd" } | { type: "partial"; text: string } | { type: "final"; text: string; backgroundOnly?: boolean } | { type: "unheard" };

function prepareRig(): string {
  const now = new Date().toISOString();
  const device = `device-rig-${rigs += 1}`;
  db.insert(people).values({ id: owner.id, displayName: "Marlow", role: "owner", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
  db.insert(devices).values({ id: device, kind: "robot", name: RIG_NAME, area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
  setValue(owner, `device:${device}`, "robot.controls", "adult");
  if (liveRigs === 0) {
    const spy = spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding: [1, 0, 0] } }) } as never);
    restoreStack = () => spy.mockRestore();
    priorDuplex = getHouseholdSettingValue("voice.duplex");
    setHouseholdSettingValue("voice.duplex", true);
  }
  liveRigs += 1;
  return device;
}

export interface Rig {
  /** The robot device this rig speaks as. */
  device: string;
  say(line: string, opts?: { events?: SttEvent[][]; gapS?: number }): Promise<TurnRecord | null>;
  sent: DuplexMessage[];
  records: TurnRecord[];
  close(): void;
  advance(seconds: number): void;
  /** The robot reports how much of an audio generation it has played. */
  played(generation: number, ms: number): void;
  /** The robot reports a line it said by itself (an announce), as routes/voiceDuplex.ts hands it to the deps. */
  robotSaid(text: string): void;
}

/** `reply` is what the model says (default one sentence); `judge` stands for the small model's addressed judgement (default: unavailable). */
export function makeRig(opts: { synth?: () => AsyncIterable<Int16Array>; reply?: string | (() => Promise<never>); /** A streamed turn whose model said these chunks (none: the model finished with no words). */ stream?: string[]; /** The turn signal a streamed fake carries (the act the person performed). */ signal?: { primary_act?: string; secondary_acts?: string[] }; judge?: Parameters<typeof makeDuplexDeps>[4] extends infer O ? (O extends { judge?: infer J } ? J : never) : never } = {}): Rig {
  const device = prepareRig();
  let closed = false;
  let clock = 1_000;
  const records: TurnRecord[] = [];
  const sent: DuplexMessage[] = [];
  const queue: SttEvent[][] = [];
  const runTurn = (() => opts.stream ? Promise.resolve({ ok: true, kind: "stream", conversationId: "c1", signal: opts.signal, status: { drain: () => [] }, tokens: (async function* () { for (const c of opts.stream!) yield c; })(), finalize: () => {} }) : typeof opts.reply === "function" ? opts.reply() : Promise.resolve({ ok: true, kind: "immediate", value: { conversation_id: "c1", reply: { text: opts.reply ?? "The tallest tree is a redwood." } } })) as never;
  const made = makeDuplexDeps(owner, runTurn, device, undefined, { judge: opts.judge ?? (async () => null) });
  const deps = {
    ...made,
    transcribe: { push: () => queue.shift() ?? [] },
    synthesize: opts.synth ?? (() => ({ async *[Symbol.asyncIterator]() { yield new Int16Array(SAMPLE_RATE / 2); } })),
    unheardLine: () => "Sorry, I did not catch that.",
    now: () => clock,
    onTurn: (r: TurnRecord) => records.push(r),
  } as unknown as DuplexDeps;
  const session = createDuplexSession(deps, (m) => sent.push(m));
  return {
    device, sent, records,
    close: () => {
      session.close();
      if (closed) return;
      closed = true;
      liveRigs -= 1;
      if (liveRigs === 0) { restoreStack?.(); restoreStack = null; setHouseholdSettingValue("voice.duplex", priorDuplex as never); }
    },
    advance: (s) => { clock += s; },
    played: (generation, ms) => session.played(generation, ms),
    robotSaid: (text) => { made.robotSaid?.(text); },
    async say(line, o = {}) {
      clock += o.gapS ?? 4;
      const before = records.length;
      queue.push(...(o.events ?? [[{ type: "speechStart" }], [{ type: "partial", text: line }], [{ type: "speechEnd" }, { type: "final", text: line }]]));
      for (let i = 0; i < 60; i += 1) { clock += 0.02; session.audio(frame()); session.tick(); await settle(); }
      return records.length > before ? records[records.length - 1]! : null;
    },
  };
}
