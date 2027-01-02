// One room for the source label's route tests: a paired bot, optionally a surveyed room with a television 60 degrees to the bot's
// right, and lines said over the real duplex socket, each from its own direction.
import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import type { TranscriptEvent } from "@/lib/duplexSession";
import { setRobotBearingOffset } from "@/lib/findAim";
import { createPlace, recordSighting, robotSourceId, type SurveyView } from "@/lib/placeMemory";
import { noteFinishedSurvey } from "@/lib/placeRoom";
import { floorFor } from "@/lib/robotFloor";
import { setValue } from "@/lib/settings";
import { createDuplexSocket } from "@/routes/voiceDuplex";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { TestClient } from "./client";

/** A direction message for a head angle in degrees, left positive. */
export const rad = (yawDeg: number) => ((90 - yawDeg) * Math.PI) / 180;
export const PERSON = rad(0);
export const TV = rad(-60);
const view = (vector: number[]): SurveyView => ({ yaw_deg: 0, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64), vector });

/** The household's first adult and their bot. */
export async function pairedBot(): Promise<{ actor: PersonRow; deviceId: string }> {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const robot = issueDeviceToken(actor.id, "robot", "Rivet");
  expect(setValue(actor, `device:${robot.deviceId}`, ROBOT_ADDRESSED_KEY, true).ok).toBe(true);
  return { actor, deviceId: robot.deviceId };
}

/** The bot has surveyed its room; `withTv` puts a television on the map, 60 degrees to its right. */
export function surveyRoom(deviceId: string, withTv = true): void {
  const now = new Date().toISOString();
  const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "couch", class: "object", bearing_deg: 40, source_id: robotSourceId(deviceId) }], now });
  if (withTv) recordSighting(id, { views: [], things: [{ label: "tv", class: "screen", bearing_deg: -60, source_id: robotSourceId(deviceId) }] }, now, { offsetDeg: 0 });
  noteFinishedSurvey({ deviceId, verdict: "known", placeId: id, placeName: "Den", seenAgain: 0, added: 0, dropped: 0, survey: { views: [], things: [] } });
  setRobotBearingOffset(deviceId, 0);
}

/** Says each line over the real duplex socket from its direction and returns the lines that reached the turn. */
export async function room(options: { hello: Record<string, unknown>; surveyed: boolean; withTv?: boolean; lines: Array<[string, number | null]>; /** The wake's floor is closed before the first line: the lines are judged as lines nobody woke the bot for. */ floorClosed?: boolean; setup?: (bot: { actor: PersonRow; deviceId: string }) => void }): Promise<{ turns: string[]; deviceId: string; actor: PersonRow; sent: unknown[] }> {
  const bot = await pairedBot();
  if (options.surveyed) surveyRoom(bot.deviceId, options.withTv ?? true);
  options.setup?.(bot);
  const turns: string[] = [];
  const runTurn = (async (_actor: unknown, _surface: unknown, text: string) => {
    turns.push(text);
    return { ok: true, kind: "immediate", value: { conversation_id: "c1", reply: { text: "Sure." } } };
  }) as never;
  const deps = makeDuplexDeps(bot.actor, runTurn, bot.deviceId);
  let next: TranscriptEvent[] = [];
  deps.transcribe = { push: () => next.splice(0) };
  deps.synthesize = () => new Int16Array(9600);
  const sent: unknown[] = [];
  const socket = createDuplexSocket(deps, { send: (data) => sent.push(data) });
  socket.message(JSON.stringify({ type: "hello", endpoint: "local", device: "Rivet", ...options.hello }));
  if (options.floorClosed) floorFor(bot.deviceId).close("closed");
  const finals = () => sent.filter((m) => typeof m === "string" && m.includes('"transcript"') && m.includes('"role":"user"')).length;
  for (const [index, [text, direction]] of options.lines.entries()) {
    if (direction !== null) socket.message(JSON.stringify({ type: "direction", rad: direction })); // null: the bot sent no direction for this line
    next = [{ type: "final", text }];
    socket.message(new ArrayBuffer(640));
    for (let i = 0; i < 200 && finals() <= index; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(finals()).toBe(index + 1);
    for (let i = 0; i < 25; i += 1) { socket.tick(); await new Promise((resolve) => setTimeout(resolve, 20)); }
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  socket.close();
  return { turns, deviceId: bot.deviceId, actor: bot.actor, sent };
}
