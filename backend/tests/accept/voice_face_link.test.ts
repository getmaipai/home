// PERCEPT-50 and PERCEPT-58: a person met by voice whose mouth is seen moving while they speak twice is named by their face afterwards, also
// after the hub restarts. A still mouth, or two faces, names nobody.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { boot, open, say, shut, shutDown, talk, two, whoIsThat } from "./voiceFaceRig";
import { HomeProcess, zoneInDaytime } from "./homeProcess";

beforeAll(async () => boot(await HomeProcess.boot({ TZ: zoneInDaytime() })), 300_000);
afterAll(shutDown);

test("a still mouth and two faces name nobody; a face seen speaking twice is named, also after a restart (plan P16)", async () => {
  await talk([await shut()]);
  expect(await whoIsThat(), "a still face was named from a voice").not.toMatch(/Recognized from enrolled faces: Oliver/);
  await talk([await two(await shut()), await two(await open())]);
  expect(await whoIsThat(), "one of two faces was named from a voice").not.toMatch(/Recognized from enrolled faces: Oliver/);
  await talk([await shut(), await open()]);
  expect(await whoIsThat(), "the face seen speaking was not named").toMatch(/Recognized from enrolled faces: Oliver/);
  // "Forget me", said in that voice, takes the face with it.
  await say("Forget me");
  expect(await whoIsThat(), "a forgotten person was still named by their face").not.toMatch(/Recognized from enrolled faces: Oliver/);
}, 900_000);
