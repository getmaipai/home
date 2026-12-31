// HP1 (people gate v0): a robot turn is answered only when a live face sits in the direction of the voice. Off by default.
// Design: getmaipai/reachy-mini docs/design/reachy-experience/people-and-sources-design.md, sections 3 and 9.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { db } from "@/db";
import { people, conversationTurns } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setValue, setHouseholdSettingValue } from "@/lib/settings";
import { sourceGateVerdict, GATE_DIRECTION_TOLERANCE_DEG } from "@/lib/peopleGate";
import { DEVICE_PEOPLE_GATE_KEY } from "@/settings/peopleGateKeys";

beforeEach(() => resetDb());
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const ev = (over: Record<string, unknown> = {}) => ({ v: 1, t_ns: 3_000_000_000, speech: true, voice_bearing_deg: 5, align_ms: 30, faces: [{ bearing_deg: 6, width_px: 120, age_ms: 30 }], ...over });
const validV2 = { v: 2, t_ns: 7, speech: true, voice_bearing_deg: 33.33, align_ms: 0, faces: [{ bearing_deg: 10.04, age_ms: 123.5, lip_activity: null, width_px: 120 }], head_yaw_deg: -5, looked: true, bearing_spread_deg: null, beams: [{ bearing_deg: -90, speech_energy: 0, kind: "focused" }, { bearing_deg: 0, speech_energy: 1.25, kind: "free" }, { bearing_deg: 90, speech_energy: 2, kind: "selected" }], mic_levels_dbfs: [-32, -31.5, -40, -39], level_delta_db: 8.5, direct_reverb_ratio_db: -7, mic_coherence: 0.8 };

describe("sourceGateVerdict", () => {
  test("a face in the direction of the voice passes", () => expect(sourceGateVerdict(ev())).toEqual({ pass: true, reason: "live_face" }));
  test("v2 accepts the commons fixture shape and rejects every out-of-contract variant", () => {
    expect(sourceGateVerdict(validV2)).toEqual(sourceGateVerdict({ v: 1, t_ns: 7, speech: true, voice_bearing_deg: 33.33, align_ms: 0, faces: [{ bearing_deg: 10.04, age_ms: 123.5, width_px: 120 }], head_yaw_deg: -5, looked: true }));
    const invalid: unknown[] = [
      { ...validV2, mic_coherence: 1.01 }, { ...validV2, bearing_spread_deg: 181 }, { ...validV2, level_delta_db: 121 },
      { ...validV2, direct_reverb_ratio_db: -121 }, { ...validV2, mic_levels_dbfs: [-121] }, { ...validV2, beams: Array(5).fill(validV2.beams[0]) },
      { ...validV2, faces: [{ ...validV2.faces[0], lip_activity: 1.1 }] }, { ...validV2, mystery: true },
      { ...validV2, name: "Sage" }, { ...validV2, transcript: "hello" }, { ...validV2, audio: "..." }, { ...validV2, embedding: [0.1] },
    ];
    expect(invalid.every((item) => sourceGateVerdict(item).reason === "invalid_evidence")).toBe(true);
    console.log("evidence-v2-accept: PASS v2_valid=1 v2_invalid_rejected=all v1_unchanged=1");
  });
  test("no evidence, bad evidence and no speech all drop", () => {
    expect(sourceGateVerdict(undefined).reason).toBe("no_evidence");
    expect(sourceGateVerdict(null).reason).toBe("no_evidence");
    expect(sourceGateVerdict({ v: 2 }).reason).toBe("invalid_evidence");
    expect(sourceGateVerdict(ev({ name: "Sage" })).reason).toBe("invalid_evidence");
    expect(sourceGateVerdict(ev({ speech: false })).reason).toBe("not_speech");
    expect(sourceGateVerdict(ev({ voice_bearing_deg: null })).reason).toBe("no_bearing");
  });
  test("a TV voice with no face, or only a face far from the voice, drops", () => {
    expect(sourceGateVerdict(ev({ voice_bearing_deg: 45, faces: [] })).reason).toBe("no_face_in_direction");
    expect(sourceGateVerdict(ev({ voice_bearing_deg: 45 })).reason).toBe("no_face_in_direction");
  });
  test("the direction tolerance is 20 degrees, and wraps around the back", () => {
    expect(sourceGateVerdict(ev({ voice_bearing_deg: 5 + GATE_DIRECTION_TOLERANCE_DEG })).pass).toBe(true);
    expect(sourceGateVerdict(ev({ voice_bearing_deg: 5 + GATE_DIRECTION_TOLERANCE_DEG + 2 })).pass).toBe(false);
    expect(sourceGateVerdict(ev({ voice_bearing_deg: 175, faces: [{ bearing_deg: -170, width_px: 90, age_ms: 0 }] })).pass).toBe(true);
  });
  test("a lagging camera, a stale face and a tiny box do not count", () => {
    expect(sourceGateVerdict(ev({ align_ms: 101 })).reason).toBe("misaligned");
    expect(sourceGateVerdict(ev({ faces: [{ bearing_deg: 5, width_px: 120, age_ms: 1600 }] })).pass).toBe(false);
    expect(sourceGateVerdict(ev({ faces: [{ bearing_deg: 5, width_px: 20, age_ms: 0 }] })).pass).toBe(false);
  });
});

async function robot(gate: boolean) {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  setHouseholdSettingValue("home.robots.enabled", true);
  const { token, deviceId } = issueDeviceToken(owner.id, "robot", "Reachy Mini", ["no_vendor_login"]);
  if (gate) expect(setValue(owner, `device:${deviceId}`, DEVICE_PEOPLE_GATE_KEY, true).ok).toBe(true);
  const device = new TestClient();
  const redeemed = await device.post("/api/auth/devices/redeem", { token }); if (redeemed.status !== 200) throw new Error(`redeem ${redeemed.status} ${await redeemed.text()}`);
  const post = (body: Record<string, unknown>, path = "/api/turn/stream") => device.post(path, { surface: "robot", spoken: true, text: "What is two plus two?", ...body });
  return { post };
}

async function withStub<T>(fn: () => Promise<T>): Promise<T> {
  __resetLlmSupervisorForTests();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: () => "Four." });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  try { return await fn(); } finally { await stub.stop(); }
}

const lines = async (res: Response) => (await res.text()).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as { type: string; code?: string; reason?: string });
const turnRows = () => db.select().from(conversationTurns).all().length;

describe("POST /api/turn/stream with the gate", () => {
  test("off by default: a robot turn with no evidence is answered as before", async () => {
    const { post } = await robot(false);
    await withStub(async () => {
      const out = await lines(await post({}));
      expect(out.at(-1)?.type).toBe("done");
    });
  });
  test("on: no evidence and a TV voice get no answer and leave no turn row", async () => {
    const { post } = await robot(true);
    await withStub(async () => {
      for (const body of [{}, { source_evidence: ev({ voice_bearing_deg: 45, faces: [] }) }, { source_evidence: ev({ speech: false }) }]) {
        const out = await lines(await post(body));
        expect(out).toHaveLength(1);
        expect(out[0]!.type).toBe("error");
        expect(out[0]!.code).toBe("source_not_person");
      }
      expect(turnRows()).toBe(0);
    });
  });
  test("on: a person speaking with a face in the direction gets a reply", async () => {
    const { post } = await robot(true);
    await withStub(async () => {
      const out = await lines(await post({ source_evidence: ev() }));
      expect(out.at(-1)?.type).toBe("done");
    });
  });
  test("on: the blocking route drops the same turns with 422", async () => {
    const { post } = await robot(true);
    await withStub(async () => {
      const res = await post({ source_evidence: ev({ faces: [] }) }, "/api/turn");
      expect(res.status).toBe(422);
      expect((await res.json() as { code: string }).code).toBe("source_not_person");
      expect((await post({ source_evidence: ev() }, "/api/turn")).status).toBe(200);
    });
  });
  test("on: a robot session that calls its turn chat is gated all the same", async () => {
    const { post } = await robot(true);
    await withStub(async () => {
      const out = await lines(await post({ surface: "chat", source_evidence: ev({ faces: [] }) }));
      expect(out[0]!.code).toBe("source_not_person");
    });
  });
  test("a person's own chat turn ignores the field and the switch", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    await withStub(async () => {
      const out = await lines(await client.post("/api/turn/stream", { surface: "chat", text: "What is two plus two?", source_evidence: ev({ faces: [] }) }));
      expect(out.at(-1)?.type).toBe("done");
    });
  });
});
