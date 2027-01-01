// PERCEPT-23: a room counts as having a television on only after one is heard. The words themselves: tests/reactionWords.test.ts.
import { expect, test } from "bun:test";

test("short lived media title is held only as a name and kind", async () => {
  const { __resetMediaDialogueForTests, holdMediaTitle, heldMediaTitle, dropMediaTitle } = await import("@/lib/perception/mediaDialogue");
  __resetMediaDialogueForTests();
  holdMediaTitle("dev-title", "The Long Harbor", "series", 100, "den-tv");
  expect(heldMediaTitle("dev-title", 60_099, "den-tv")).toEqual({ name: "The Long Harbor", kind: "series" });
  expect(heldMediaTitle("dev-title", 60_099, "kitchen-tv")).toBeNull();
  expect(heldMediaTitle("dev-title", 60_100, "den-tv")).toBeNull();
  holdMediaTitle("dev-title", "Private Thing", "title", 61_000);
  dropMediaTitle("dev-title");
  expect(heldMediaTitle("dev-title", 61_001)).toBeNull();
  console.log("media-knowledge: PASS followup_named=1 expired=1 persisted=0");
});

test("a room with no television or music heard is not listened to", async () => {
  const { mediaHeardRecently, noteMediaSound, MEDIA_HEARD_MS } = await import("@/lib/perception/mediaDialogue");
  noteMediaSound("dev-tv", "dog_barking", 0);
  expect(mediaHeardRecently("dev-tv", 1)).toBe(false);
  noteMediaSound("dev-tv", "music_tv", 0);
  expect(mediaHeardRecently("dev-tv", 1)).toBe(true);
  expect(mediaHeardRecently("dev-tv", MEDIA_HEARD_MS)).toBe(false);
});
