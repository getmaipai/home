import { describe, expect, test } from "bun:test";

import { createDuplexSession, type DuplexDeps } from "@/lib/duplexSession";
import { parseRobotCommand, runRobotCommand } from "@/lib/robotCommands";

const FRAME = 320;
const frame = () => new Int16Array(FRAME).fill(4000);
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

function rig(text: string, withCommands: boolean) {
  let clock = 0;
  const sent: unknown[] = [];
  const synth: string[] = [];
  const replies: string[] = [];
  let volume = 70;
  const deps = {
    transcribe: { push: (() => { let n = 0; return () => (n++ === 0 ? [{ type: "final", text }] : []); })() },
    async *reply(t: string) { replies.push(t); yield "model reply"; },
    synthesize(s: string) { synth.push(s); return { async *[Symbol.asyncIterator]() { yield new Int16Array(4800); } }; },
    now: () => clock,
    ...(withCommands ? {
      robotCommand: (t: string) => {
        const parsed = parseRobotCommand(t, ["Reachy"]);
        return parsed ? runRobotCommand(parsed, { currentVolume: () => volume, setVolume: (n: number) => { volume = n; return true; } }) : null;
      },
    } : {}),
  } as unknown as DuplexDeps;
  const session = createDuplexSession(deps, (m) => sent.push(m));
  return {
    sent, synth, replies, session, volume: () => volume,
    async run() { for (let i = 0; i < 20; i++) { clock += 0.02; session.audio(frame()); session.tick(); await settle(); } },
  };
}

const commands = (sent: unknown[]) => sent.filter((m): m is Record<string, unknown> => !!m && !(m instanceof Uint8Array) && (m as { type?: string }).type === "command");

describe("robot commands in a session", () => {
  test("a volume command sends the command, says one short line and never calls the model", async () => {
    const r = rig("Reachy, lower your volume.", true);
    await r.run();
    expect(commands(r.sent)).toEqual([{ type: "command", name: "volume", command_id: "volume_down", level: 60 }]);
    expect(r.synth).toEqual(["Okay, quieter."]);
    expect(r.replies).toEqual([]);
    expect(r.volume()).toBe(60);
    r.session.close();
  });
  test("a look command sends the move and speaks the confirmation", async () => {
    const r = rig("look left", true);
    await r.run();
    expect(commands(r.sent).map((m) => m.name)).toEqual(["look_direction"]);
    expect(r.synth).toEqual(["Okay, looking left."]);
    r.session.close();
  });
  test("an ordinary line still goes to the model and sends no command", async () => {
    const r = rig("what is the weather like today", true);
    await r.run();
    expect(commands(r.sent)).toEqual([]);
    expect(r.replies).toEqual(["what is the weather like today"]);
    r.session.close();
  });
  test("without the commands dependency nothing changes", async () => {
    const r = rig("lower your volume", false);
    await r.run();
    expect(commands(r.sent)).toEqual([]);
    expect(r.replies).toEqual(["lower your volume"]);
    r.session.close();
  });
});
