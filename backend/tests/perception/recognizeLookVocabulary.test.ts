// A door camera sees cars and trucks: recognize asks the Stack's look for every class, not only the household list.
import { afterEach, expect, test } from "bun:test";
import sharp from "sharp";
import { __clearRecognizeCacheForTests, recognize } from "@/lib/perception/recognize";
import { __enableDefaultStackClientForTests, __setStackClientForTests } from "@/lib/stackEngine";
import type { StackClient } from "@/lib/stack/client";

afterEach(() => { __clearRecognizeCacheForTests(); __enableDefaultStackClientForTests(); });

test("the default look sends vocabulary=all and a truck from the Stack becomes a vehicle", async () => {
  const sent: Array<string | null> = [];
  __setStackClientForTests({ look: async (form: FormData) => { sent.push(form.get("vocabulary") as string | null); return { objects: [{ label: "truck", count: 1, score: .9, box: [.1, .2, .5, .4], uncertain: false }] }; } } as unknown as StackClient);
  const jpeg = new Uint8Array(await sharp({ create: { width: 32, height: 32, channels: 3, background: "#963" } }).jpeg().toBuffer());
  const result = await recognize({ source_id: "source-door", media: { kind: "inline" }, context: { surface: "agent", asker_id: null, learn: false, want: ["vehicles"] } } as never, jpeg, { faces: async () => [], find: async () => ({ state: "unavailable" }), ask: async () => "{}" });
  expect(sent).toEqual(["all"]);
  expect(result.vehicles[0]?.type).toBe("truck");
});
