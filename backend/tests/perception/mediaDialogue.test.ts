// PERCEPT-23 (rules I1, I3): film dialogue is transcribed only while a television or music is heard, for a few seconds, then dropped.
import { expect, test } from "bun:test";
import { createMediaDialogue, DIALOGUE_KEEP_MS, DIALOGUE_LISTEN_MS } from "@/lib/perception/mediaDialogue";

let clock = 0;
let transcribed = 0;
const audio = new Float32Array(160);
const make = () => createMediaDialogue({ now: () => clock, transcribe: async () => { transcribed++; return "we are not going back to the island"; } });

test("room speech with no media makes no transcript", async () => {
  clock = 0; transcribed = 0;
  const d = make();
  expect(await d.hear(audio)).toBe(false);
  d.sound("speech");
  expect(await d.hear(audio)).toBe(false);
  expect(transcribed).toBe(0);
  expect(d.lines()).toEqual([]);
});

test("while media is heard it listens for a few seconds only", async () => {
  clock = 0; transcribed = 0;
  const d = make();
  d.sound("music_tv");
  expect(await d.hear(audio)).toBe(true);
  clock = DIALOGUE_LISTEN_MS + 1;
  expect(await d.hear(audio)).toBe(false);
  expect(transcribed).toBe(1);
  d.sound("music_tv");
  expect(await d.hear(audio)).toBe(false);
});

test("the words are dropped after a short time, when media stops, and on request", async () => {
  clock = 0;
  const d = make();
  d.sound("music_tv");
  await d.hear(audio);
  expect(d.lines()).toEqual(["we are not going back to the island"]);
  clock = DIALOGUE_KEEP_MS + 1;
  expect(d.lines()).toEqual([]);
  clock = 0;
  d.sound("quiet"); d.sound("music_tv");
  await d.hear(audio);
  d.sound("quiet");
  expect(d.lines()).toEqual([]);
  d.sound("music_tv"); await d.hear(audio); d.drop();
  expect(d.lines()).toEqual([]);
});

test("media that stops while a clip is being transcribed leaves nothing", async () => {
  clock = 0;
  let release!: (s: string) => void;
  const d = createMediaDialogue({ now: () => clock, transcribe: () => new Promise<string>((r) => { release = r; }) });
  d.sound("music_tv");
  const pending = d.hear(audio);
  d.sound("speech");
  release("private words in the room");
  expect(await pending).toBe(false);
  expect(d.lines()).toEqual([]);
});

test("a room with no television or music heard is not listened to", async () => {
  const { mediaHeardRecently, noteMediaSound, MEDIA_HEARD_MS } = await import("@/lib/perception/mediaDialogue");
  noteMediaSound("dev-tv", "dog_barking", 0);
  expect(mediaHeardRecently("dev-tv", 1)).toBe(false);
  noteMediaSound("dev-tv", "music_tv", 0);
  expect(mediaHeardRecently("dev-tv", 1)).toBe(true);
  expect(mediaHeardRecently("dev-tv", MEDIA_HEARD_MS)).toBe(false);
});
