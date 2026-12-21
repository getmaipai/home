// PERCEPT-23: a room counts as having a television on only after one is heard. The words themselves: tests/reactionWords.test.ts.
import { expect, test } from "bun:test";

test("a room with no television or music heard is not listened to", async () => {
  const { mediaHeardRecently, noteMediaSound, MEDIA_HEARD_MS } = await import("@/lib/perception/mediaDialogue");
  noteMediaSound("dev-tv", "dog_barking", 0);
  expect(mediaHeardRecently("dev-tv", 1)).toBe(false);
  noteMediaSound("dev-tv", "music_tv", 0);
  expect(mediaHeardRecently("dev-tv", 1)).toBe(true);
  expect(mediaHeardRecently("dev-tv", MEDIA_HEARD_MS)).toBe(false);
});
