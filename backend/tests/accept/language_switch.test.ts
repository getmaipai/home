// G09: what the robot's speaker hears decides the language of the reply. TV noise, a bare "si", and a low-confidence mumble leave the voice in
// English; a full Spanish sentence switches the reply to the Spanish voice; the next English sentence returns it. The hub is a real process, the
// robot a paired device with its own session on the voice socket, and the Stack a stand-in that says what it heard and records the voice
// each reply was spoken with.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack } from "./fakeStack";
import { HomeProcess, VoiceSocket, pairRobot, type Session } from "./homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let robot: VoiceSocket;
const ES = "pocket-tts-voice-es-alba";
const PT = "pocket-tts-voice-pt-alba";

beforeAll(async () => {
  stack = new FakeStack(() => "Of course.");
  stack.voices = [ES, PT];
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  const paired = await pairRobot(home, owner);
  const devices = (await (await owner.get("/api/devices")).json()) as { devices?: Array<{ id: string; kind: string }> } | Array<{ id: string; kind: string }>;
  const robotId = (Array.isArray(devices) ? devices : devices.devices!).find((d) => d.kind === "robot")!.id;
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.answer_when_addressed", value: false })).status).toBe(200); // these tests speak without saying its name
  robot = await VoiceSocket.open(home, paired.cookie);
}, 180_000);

afterAll(async () => { robot?.close(); await stack?.stop(); await home?.destroy(); });

/** Says one thing to the robot and returns the voice of the reply it got, or null when it stayed quiet. */
async function hear(text: string, language: "en" | "es" | "pt" | "und", confidence: number): Promise<string | null> {
  const before = stack.spoken.length;
  stack.heard = { text, language, confidence };
  await robot.say(1.5);
  await Bun.sleep(3500);
  const replies = stack.spoken.slice(before).filter((s) => s.text.includes("Of course"));
  return replies.length ? replies[replies.length - 1]!.voice : null;
}
const language = (voice: string | null) => (voice === null ? "quiet" : voice.startsWith("es/") ? "es" : voice.startsWith("pt/") ? "pt" : "en");

test("noise, a bare si and a mumble stay English, a Spanish sentence switches, English returns", async () => {
  await hear("Hello there, how are you today", "en", 0.95);        // the room is in English
  const seen = [
    await hear("[music] la la la", "es", 0.4),                      // TV noise
    await hear("si", "es", 0.9),                                    // one word
    await hear("mm the yes um", "es", 0.3),                         // a mumble the engine is unsure of
    await hear("Quiero saber qué tiempo hará mañana por la tarde", "es", 0.96),
    await hear("Thank you, that is all I needed to know", "en", 0.95),
  ].map(language);
  expect(seen).toEqual(["en", "en", "en", "es", "en"]);
}, 240_000);

test("a Brazilian Portuguese sentence switches the reply to the Portuguese voice and English returns", async () => {
  await hear("Hello there, how are you today", "en", 0.95);
  const seen = [
    await hear("Quero saber que horas são agora mesmo por favor", "pt", 0.96),
    await hear("Thank you, that is all I needed to know", "en", 0.95),
  ].map(language);
  expect(seen).toEqual(["pt", "en"]);
}, 240_000);

test("PERCEPT-02: once Latin American Spanish or Brazilian Portuguese holds the voice, a hum or one stray English word does not take it back", async () => {
  await hear("Hello there, how are you today", "en", 0.95);
  const spanish = [
    await hear("Ahorita quiero que me prendas la luz de la recámara", "es", 0.96),
    await hear("okay", "en", 0.95),                                 // one word
    await hear("mm hmm uh huh", "en", 0.95),                        // a hum
    await hear("Thank you, that is all I needed to know", "en", 0.95),
  ].map(language);
  expect(spanish).toEqual(["es", "es", "es", "en"]);
  const portuguese = [
    await hear("A gente vai pegar o ônibus daqui a pouco, tá bom", "pt", 0.96),
    await hear("okay", "en", 0.95),
    await hear("Thank you, that is all I needed to know", "en", 0.95),
  ].map(language);
  expect(portuguese).toEqual(["pt", "pt", "en"]);
}, 240_000);
