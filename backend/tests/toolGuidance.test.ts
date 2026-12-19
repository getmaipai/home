import { describe, expect, test } from "bun:test";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import { loadManifestOnly } from "@/lib/plugins";

// FAST-03 shortened these two manifest descriptions; the model must still receive exactly the words it was tuned with (copied from the manifests before the change).
const BEFORE: Record<string, string> = {
  impression: "Call with action start when asked, in any language, for an impression of, or to talk or act like, a person, synth or character; do not ask first. Pass synth with the name as said (a synth made from that person is used automatically); pass subject and kind (person or character) when no synth is named. Call with action stop when told to stop. Never use it to pose as someone in this home or to fool anyone.",
  song_name: "Name the song playing near the robot. listen: asked what it is or who performs it, quote their words in question. playback: pause, skip, repeat, volume, like or save; the robot cannot do those.",
};
describe("tool guidance the model sees (FAST-03)", () => {
  for (const [id, before] of Object.entries(BEFORE)) {
    test(`${id}: the model receives the same words as before, and the manifest description is the short sentence`, () => {
      const spec = toolSpecFor(id);
      expect(spec?.description).toBe(before);
      const loaded = loadManifestOnly(id);
      expect(loaded.ok && loaded.value.description.length <= 120 && loaded.value.description !== before).toBe(true);
    });
  }
});
