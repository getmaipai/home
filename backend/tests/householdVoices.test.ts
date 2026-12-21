// VOICES-04: a voice made from a clip, end to end through the routes: who may make one, what the Stack is asked,
// what a person of each age sees, and what a saved choice (a person's or a robot's) sends to the speech engine.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { clonedVoicesDir } from "@/lib/paths";
import { setHouseholdSettingValue } from "@/lib/settings";
import { synthesizeSpeech } from "@/lib/tts";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { voiceForSpeech } from "@/lib/voiceForSpeech";
import { householdVoiceSpeech } from "@/lib/clonedVoices";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import { startStackFixture, IDENTITY_HEADERS, type StackFixture } from "./stackFixture";

let fixture: StackFixture | undefined;
let speechForms: Array<Record<string, string>> = [];
let speechReply: () => Response = () => new Response(new Uint8Array(2048), { headers: { "content-type": "audio/wav", ...IDENTITY_HEADERS } });
const stackVoice = (id: string) => ({ id, name: id, description: "A voice", language: "en", country: "US", gender: "female", source: "preset", engine: "chatterbox-turbo", onDisk: true, licence: null, revision: "r1" });

beforeEach(() => {
  resetDb();
  if (existsSync(clonedVoicesDir)) for (const f of readdirSync(clonedVoicesDir)) rmSync(join(clonedVoicesDir, f), { force: true });
  speechForms = [];
  speechReply = () => new Response(new Uint8Array(2048), { headers: { "content-type": "audio/wav", ...IDENTITY_HEADERS } });
  fixture = startStackFixture({
    "GET /stack/v1/voices": () => Response.json({ voices: [stackVoice("chatterbox-turbo-voice-default")] }),
    "POST /v1/audio/speech": async (req) => {
      const form = await req.formData();
      speechForms.push(Object.fromEntries([...form.entries()].map(([name, value]) => [name, String(value)])));
      return speechReply();
    },
  });
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  __setStackClientForTests(fixture.client);
});
afterEach(() => { fixture?.stop(); fixture = undefined; __resetStackEngineForTests(); });

const wav = (name = "clip.wav") => new File([new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4])], name, { type: "audio/wav" });
async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const make = async (displayName: string, role: string) => {
    const created = (await (await owner.post("/api/people", { displayName, role, secret: "0000" })).json()) as { id: string };
    const client = new TestClient();
    expect((await client.post("/api/auth/verify-secret", { personId: created.id, secret: "0000" })).status).toBe(200);
    return { client, id: created.id };
  };
  return { owner, admin: await make("Marlow", "admin"), adult: await make("Bramble", "adult"), teen: await make("Nova", "teen"), child: await make("Poppy", "child") };
}
async function makeVoice(client: TestClient, fields: Record<string, string> = {}, file: File = wav()): Promise<Response> {
  const form = new FormData();
  form.set("label", fields.label ?? "Cutey");
  form.set("file", file);
  for (const [name, value] of Object.entries(fields)) if (name !== "label") form.set(name, value);
  return client.postForm("/api/voice/cloned", form);
}

describe("renaming a voice", () => {
  test("an owner or admin renames it (trimmed); the id, clip and choices stay; others are refused", async () => {
    const h = await household();
    const made = (await (await makeVoice(h.owner, { label: "Cutey" })).json()) as { id: string };
    const rename = (client: TestClient, label: string) => client.post(`/api/voice/cloned/${made.id}/rename`, { label });
    for (const who of [h.adult, h.teen, h.child]) expect((await rename(who.client, "Nope")).status).toBe(403);
    const res = await rename(h.admin.client, "  Bee-Mo  ");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: made.id, label: "Bee-Mo" });
    expect((await rename(h.owner, "   ")).status).toBe(400);
    expect((await rename(h.owner, "x".repeat(41))).status).toBe(400);
    expect((await h.owner.post("/api/voice/cloned/voice-nosuchone1/rename", { label: "A" })).status).toBe(404);
    const list = (await (await h.owner.get("/api/voice/cloned")).json()) as { voices: Array<{ id: string; label: string }> };
    expect(list.voices).toEqual([expect.objectContaining({ id: made.id, label: "Bee-Mo" })]);
  });
});

describe("conversion files", () => {
  test("uploads, lists, serves by purpose signed URLs and deletes conversion files", async () => {
    const h = await household();
    const made = (await (await makeVoice(h.owner)).json()) as { id: string };
    const form = new FormData();
    form.set("model", new File([new Uint8Array([1, 2, 3])], "voice.pth"));
    form.set("index", new File([new Uint8Array([4, 5])], "voice.index"));
    expect((await h.owner.postForm(`/api/voice/cloned/${made.id}/conversion`, form)).status).toBe(200);
    const list = (await (await h.owner.get("/api/voice/cloned")).json()) as { voices: Array<{ id: string; hasConversion?: boolean }> };
    expect(list.voices[0]).toMatchObject({ id: made.id, hasConversion: true });
    const speech = householdVoiceSpeech(made.id)!;
    const modelUrl = new URL(speech.conversionUrl!); const indexUrl = new URL(speech.conversionIndexUrl!);
    expect((await new TestClient().get(`${modelUrl.pathname}${modelUrl.search}`)).status).toBe(200);
    expect((await new TestClient().get(`${indexUrl.pathname}${indexUrl.search}`)).status).toBe(200);
    const clip = new URL(speech.voiceUrl);
    expect((await new TestClient().get(`/api/voice/cloned/${made.id}/conversion/model${clip.search}`)).status).toBe(403);
    expect((await h.owner.post(`/api/voice/cloned/${made.id}/conversion/delete`, {})).status).toBe(200);
    expect(existsSync(join(clonedVoicesDir, `${made.id}.pth`))).toBe(false);
    expect(existsSync(join(clonedVoicesDir, `${made.id}.index`))).toBe(false);
  });
  test("only creator or owner/admin may upload and extensions are explained", async () => {
    const h = await household(); const made = (await (await makeVoice(h.owner)).json()) as { id: string };
    const form = new FormData(); form.set("model", new File([new Uint8Array([1])], "voice.bin"));
    const bad = await h.owner.postForm(`/api/voice/cloned/${made.id}/conversion`, form);
    expect(bad.status).toBe(400); expect(JSON.stringify(await bad.json())).toContain(".pth");
    const valid = new FormData(); valid.set("model", new File([new Uint8Array([1])], "voice.pth"));
    expect((await h.adult.client.postForm(`/api/voice/cloned/${made.id}/conversion`, valid)).status).toBe(403);
    expect((await h.admin.client.postForm(`/api/voice/cloned/${made.id}/conversion`, valid)).status).toBe(200);
    expect((await new TestClient().postForm(`/api/voice/cloned/${made.id}/conversion`, valid)).status).toBe(401);
  });
});

describe("making a voice", () => {
  test("speech multipart carries the conversion addresses when the saved voice has files", async () => {
    const h = await household();
    const made = (await (await makeVoice(h.owner)).json()) as { id: string };
    const form = new FormData(); form.set("model", new File([new Uint8Array([1])], "voice.pth")); form.set("index", new File([new Uint8Array([2])], "voice.index"));
    await h.owner.postForm(`/api/voice/cloned/${made.id}/conversion`, form);
    const { synthesizeSpeech } = await import("@/lib/tts");
    await synthesizeSpeech("Hello", made.id);
    expect(speechForms.at(-1)?.conversion_url).toContain("/conversion/model?t=");
    expect(speechForms.at(-1)?.conversion_index_url).toContain("/conversion/index?t=");
  });
  test("every member can make one (V4): owner, admin, member, teen and child each get 201; a minor may not set liveliness or pitch", async () => {
    const h = await household();
    for (const [name, who] of [["adult", h.adult], ["teen", h.teen], ["child", h.child]] as const) {
      const res = await makeVoice(who.client, { label: `By ${name}` });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ label: `By ${name}`, creatorId: who.id });
      const tuned = await makeVoice(who.client, { label: "Tuned", temperature: "1.2" });
      expect(tuned.status).toBe(400);
      expect((await makeVoice(who.client, { label: "Tuned", pitch_semitones: "2" })).status).toBe(400);
    }
    expect((await makeVoice(h.admin.client, { label: "By admin", temperature: "1.2" })).status).toBe(201);
    expect((await makeVoice(h.owner, { label: "By owner" })).status).toBe(201);
    expect(((await (await h.owner.get("/api/voice/cloned")).json()) as { voices: unknown[] }).voices).toHaveLength(5);
  });

  test("a parent or admin sees, listens to and deletes a minor's voice; another member cannot delete it", async () => {
    const h = await household();
    const teenVoice = (await (await makeVoice(h.teen.client, { label: "Nova voice" })).json()) as { id: string };
    const childVoice = (await (await makeVoice(h.child.client, { label: "Poppy voice" })).json()) as { id: string };
    for (const guardian of [h.owner, h.admin.client]) {
      const list = (await (await guardian.get("/api/voice/cloned")).json()) as { voices: Array<{ id: string; creatorId: string; creatorName: string }> };
      expect(list.voices).toEqual(expect.arrayContaining([expect.objectContaining({ id: teenVoice.id, creatorId: h.teen.id, creatorName: "Nova" }), expect.objectContaining({ id: childVoice.id, creatorId: h.child.id, creatorName: "Poppy" })]));
      const manager = (await (await guardian.get("/api/voice/voices")).json()) as { voices: Array<{ id: string }> };
      expect(manager.voices.map((v) => v.id)).toEqual(expect.arrayContaining([teenVoice.id, childVoice.id]));
      expect((await guardian.post(`/api/voice/voices/${teenVoice.id}/preview`)).status).toBe(200);
      expect((await guardian.post(`/api/voice/voices/${childVoice.id}/preview`)).status).toBe(200);
    }
    // A member who is not a parent or admin, and another minor, cannot delete someone else's voice.
    expect((await h.adult.client.post(`/api/voice/cloned/${childVoice.id}/delete`)).status).toBe(403);
    expect((await h.teen.client.post(`/api/voice/cloned/${childVoice.id}/delete`)).status).toBe(403);
    expect((await h.admin.client.post(`/api/voice/cloned/${teenVoice.id}/delete`)).status).toBe(200);
    expect((await h.owner.post(`/api/voice/cloned/${childVoice.id}/delete`)).status).toBe(200);
    expect(((await (await h.owner.get("/api/voice/cloned")).json()) as { voices: unknown[] }).voices).toHaveLength(0);
  });

  test("a minor deletes their own voice, and the delete clears who was using it", async () => {
    const h = await household();
    const mine = (await (await makeVoice(h.teen.client, { label: "Mine" })).json()) as { id: string };
    expect((await h.teen.client.post(`/api/voice/cloned/${mine.id}/select`, {})).status).toBe(200);
    expect((await h.teen.client.post(`/api/voice/cloned/${mine.id}/delete`)).status).toBe(200);
    const nova = db.select().from(people).where(eq(people.id, h.teen.id)).get()!;
    expect(voiceForSpeech({ actor: nova })).toBe("default");
  });

  test("temperature and pitch are stored, returned, and sent to the Stack with the first render; the voice is usable at once", async () => {
    const h = await household();
    const res = await makeVoice(h.owner, { temperature: "1.05", pitch_semitones: "-1" });
    expect(res.status).toBe(201);
    const made = (await res.json()) as { id: string; temperature: number; pitchSemitones: number };
    expect(made).toMatchObject({ temperature: 1.05, pitchSemitones: -1 });
    expect(made.id).toMatch(/^voice-[a-z0-9]+$/);
    expect(speechForms.at(-1)).toMatchObject({ voice_url: expect.stringContaining(`/api/voice/cloned/${made.id}/file`), temperature: "1.05", pitch_semitones: "-1" });
    // Previewing serves the first render from memory: the Stack is not asked again.
    const before = speechForms.length;
    const preview = await h.owner.post(`/api/voice/voices/${made.id}/preview`);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-type")).toBe("audio/wav");
    expect(speechForms).toHaveLength(before);
  });

  test("out-of-range values are refused with the plain message and no voice is kept", async () => {
    const h = await household();
    const hot = await makeVoice(h.owner, { temperature: "2.5" });
    expect(hot.status).toBe(400);
    expect(((await hot.json()) as { error: string }).error).toBe("The sampling temperature must be a number from 0.1 to 2.0.");
    const high = await makeVoice(h.owner, { pitch_semitones: "13" });
    expect(high.status).toBe(400);
    expect(((await high.json()) as { error: string }).error).toBe("The pitch offset must be a number from -12 to 12 semitones.");
    expect(((await (await h.owner.get("/api/voice/cloned")).json()) as { voices: unknown[] }).voices).toHaveLength(0);
  });

  test("a recording the engine refuses (too short) is not kept and the engine's words reach the person", async () => {
    const h = await household();
    speechReply = () => Response.json({ detail: "The reference recording must be 6 to 30 seconds long; this one is 4.0 seconds." }, { status: 400 });
    const res = await makeVoice(h.owner);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("6 to 30 seconds");
    expect(((await (await h.owner.get("/api/voice/cloned")).json()) as { voices: unknown[] }).voices).toHaveLength(0);
  });

  test("a recording in a format the engine cannot read is refused before it is stored", async () => {
    const h = await household();
    const res = await makeVoice(h.owner, {}, new File([new Uint8Array([1, 2, 3])], "clip.webm", { type: "audio/webm" }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("WAV, MP3 or FLAC");
  });

  test("a Stack that is down does not undo the voice", async () => {
    const h = await household();
    speechReply = () => new Response("down", { status: 503 });
    expect((await makeVoice(h.owner)).status).toBe(201);
  });
});

describe("who sees and picks a voice made at home", () => {
  test("every member lists it beside the Stack's voices and previews it; a teen picks it; a child's own pick stays with a parent", async () => {
    const h = await household();
    const made = (await (await makeVoice(h.owner)).json()) as { id: string };
    const ids = async (client: TestClient) => ((await (await client.get("/api/voice/voices")).json()) as { voices: Array<{ id: string }> }).voices.map((v) => v.id);
    expect(await ids(h.owner)).toContain(made.id);
    expect(await ids(h.adult.client)).toContain(made.id);
    expect(await ids(h.teen.client)).toContain(made.id);
    expect(await ids(h.child.client)).toContain(made.id);
    for (const who of [h.adult, h.teen, h.child]) expect((await who.client.post(`/api/voice/voices/${made.id}/preview`)).status).toBe(200);
    expect((await h.adult.client.post(`/api/voice/cloned/${made.id}/select`, {})).status).toBe(200);
    expect((await h.teen.client.post(`/api/voice/cloned/${made.id}/select`, {})).status).toBe(200);
    // A child never chooses their own voice (a parent does, existing rule), clip voice or not.
    expect((await h.child.client.post(`/api/voice/cloned/${made.id}/select`, {})).status).toBe(403);
  });

  test("a voice made at home is accepted as a robot's voice and as a person's, and a parent can give one to a child", async () => {
    const h = await household();
    const made = (await (await makeVoice(h.owner)).json()) as { id: string };
    const own = await h.owner.put("/api/settings", { scope: `person:${(await (await h.owner.get("/api/auth/me")).json() as { id: string }).id}`, key: "tts.voice_id", value: made.id });
    expect(own.status).toBe(200);
    const forChild = await h.owner.put("/api/settings", { scope: `person:${h.child.id}`, key: "tts.voice_id", value: made.id });
    expect(forChild.status).toBe(200);
    const poppy = db.select().from(people).where(eq(people.id, h.child.id)).get()!;
    expect(voiceForSpeech({ actor: poppy })).toBe(made.id);
  });
});

describe("speaking with a saved choice", () => {
  test("a saved household voice sends its clip address, temperature and pitch; a voice without them sends neither; the engine default sends no voice", async () => {
    const h = await household();
    const cutey = (await (await makeVoice(h.owner, { label: "Cutey", temperature: "1.05", pitch_semitones: "-1" })).json()) as { id: string };
    const plain = (await (await makeVoice(h.owner, { label: "Plain" })).json()) as { id: string };
    speechForms = [];
    expect((await synthesizeSpeech("Soooo hi", cutey.id)).ok).toBe(true);
    expect(speechForms.at(-1)).toMatchObject({ text: "Soooo hi", temperature: "1.05", pitch_semitones: "-1" });
    expect(speechForms.at(-1)!.voice_url).toContain(`/cloned/${cutey.id}/file`);
    expect((await synthesizeSpeech("hello", plain.id)).ok).toBe(true);
    expect(speechForms.at(-1)!.temperature).toBeUndefined();
    expect(speechForms.at(-1)!.pitch_semitones).toBeUndefined();
    expect((await synthesizeSpeech("hello", "default")).ok).toBe(true);
    expect(speechForms.at(-1)!.voice_url).toBeUndefined();
  });

  test("a zero pitch offset is sent as no shift at all", async () => {
    const h = await household();
    const flat = (await (await makeVoice(h.owner, { pitch_semitones: "0" })).json()) as { id: string };
    speechForms = [];
    await synthesizeSpeech("hello", flat.id);
    expect(speechForms.at(-1)!.pitch_semitones).toBeUndefined();
  });
});

describe("a robot's voice (robot.voice.id)", () => {
  test("a voice made at home can be chosen for a robot; the robot then speaks it for an adult and for a child", async () => {
    const h = await household();
    const made = (await (await makeVoice(h.owner, { label: "Cutey", temperature: "1.05" })).json()) as { id: string };
    const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    const { deviceId } = issueDeviceToken(sage.id, "robot", "Riff");
    const set = await h.owner.put("/api/settings", { scope: `device:${deviceId}`, key: "robot.voice.id", value: made.id });
    expect(set.status).toBe(200);
    expect(voiceForSpeech({ actor: sage, deviceId })).toBe(made.id);
    const poppy = db.select().from(people).where(eq(people.id, h.child.id)).get()!;
    expect(voiceForSpeech({ actor: poppy, deviceId })).toBe(made.id);
    // The speech seam turns the saved id into the clip address and the voice's own temperature.
    speechForms = [];
    await synthesizeSpeech("Hi", voiceForSpeech({ actor: sage, deviceId }));
    expect(speechForms.at(-1)).toMatchObject({ temperature: "1.05" });
  });

  test("a child whose saved voice is a voice made at home speaks it", async () => {
    const h = await household();
    const made = (await (await makeVoice(h.owner)).json()) as { id: string };
    expect((await h.owner.put("/api/settings", { scope: `person:${h.child.id}`, key: "tts.voice_id", value: made.id })).status).toBe(200);
    const poppy = db.select().from(people).where(eq(people.id, h.child.id)).get()!;
    expect(voiceForSpeech({ actor: poppy })).toBe(made.id);
  });
});

describe("Home's default voice (tts.home_voice)", () => {
  test("only an admin sets it; a person with no voice of their own, and a robot with none, speak it; a child gets it too (V4)", async () => {
    const h = await household();
    const made = (await (await makeVoice(h.owner, { label: "Cutey", temperature: "1.05" })).json()) as { id: string };
    expect((await h.adult.client.put("/api/settings", { scope: "household", key: "tts.home_voice", value: made.id })).status).toBe(403);
    expect((await h.admin.client.put("/api/settings", { scope: "household", key: "tts.home_voice", value: made.id })).status).toBe(200);
    const adult = db.select().from(people).where(eq(people.id, h.adult.id)).get()!;
    expect(voiceForSpeech({ actor: adult })).toBe(made.id);
    const child = db.select().from(people).where(eq(people.id, h.child.id)).get()!;
    expect(voiceForSpeech({ actor: child })).toBe(made.id);
    // A person's own choice still wins over the home default.
    const { setPersonTtsVoiceUnchecked } = await import("@/lib/settings");
    setPersonTtsVoiceUnchecked(adult, "vera");
    expect(voiceForSpeech({ actor: adult })).toBe("vera");
  });

  test("the engine's built-in voice can be the home default; a child speaks it too", async () => {
    const h = await household();
    expect((await h.owner.put("/api/settings", { scope: "household", key: "tts.home_voice", value: "chatterbox-turbo-voice-default" })).status).toBe(200);
    const child = db.select().from(people).where(eq(people.id, h.child.id)).get()!;
    expect(voiceForSpeech({ actor: child })).toBe("chatterbox-turbo-voice-default");
  });
});
