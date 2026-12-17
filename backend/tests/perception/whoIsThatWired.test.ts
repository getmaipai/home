// PERCEPT-28 wired: who may be offered `who_is_that`, and what one call looks at. An upload is examined and teaches nothing (rule I8).
import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createBenchPeople } from "../../scripts/bench/conversationRunner";
import { addCamera, __setCameraFetchForTests } from "@/lib/perception/cameraSource";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { storeFile } from "@/lib/attachments";
import { runWhoIsThat, whoIsThatAllowed, type WhoIsThatInput } from "@/lib/perception/whoIsThat";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  setHouseholdSettingValue("home.base_url", "http://192.0.2.5:8123/");
  setHouseholdSettingValue("home.access_token", "test-token");
});

const seen: WhoIsThatInput[] = [];
const look = async (input: WhoIsThatInput) => (seen.push(input), "That looks like Nova Reed.");
const ask = (over: Partial<Parameters<typeof runWhoIsThat>[0]> = {}) =>
  runWhoIsThat({ actor: people.owner, band: "adult", title: "Film X", camera: "", conversationId: "conv-none01", temporary: false, ...over }, look);

test("offered only to an adult with a picture or a camera", () => {
  expect(whoIsThatAllowed(people.owner, "adult", false)).toBe(false);
  expect(whoIsThatAllowed(people.owner, "adult", true)).toBe(true);
  expect(whoIsThatAllowed(people.owner, "child", true)).toBe(false);
  expect(addCamera(people.owner, "camera.den").ok).toBe(true);
  expect(whoIsThatAllowed(people.owner, "adult", false)).toBe(true);
});

test("an uploaded picture is looked at and never kept", async () => {
  seen.length = 0;
  const conversation = resolveOrCreateConversation(people.owner, "chat");
  if (!conversation.ok) throw new Error(conversation.error);
  const stored = storeFile(people.owner, { conversationId: conversation.value.id, turnId: null, mediaType: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 1, 2, 0xff, 0xd9]), name: "screen.jpg" });
  if (!stored.ok) throw new Error(stored.error);
  expect(await ask({ conversationId: conversation.value.id })).toBe("That looks like Nova Reed.");
  expect(seen).toHaveLength(1);
  expect(seen[0]!.keep).toBe(false);
});

test("a camera picture may be kept", async () => {
  seen.length = 0;
  __setCameraFetchForTests(async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } }));
  expect(addCamera(people.owner, "camera.den").ok).toBe(true);
  await ask();
  __setCameraFetchForTests(null);
  expect(seen[0]!.keep).toBe(true);
});

test("with no title, or nothing to look at, nothing is examined", async () => {
  seen.length = 0;
  expect(await ask({ title: "" })).toContain("which show");
  expect(await ask()).toContain("Send a picture");
  expect(seen).toHaveLength(0);
});
