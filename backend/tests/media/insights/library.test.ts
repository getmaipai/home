import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../../reset-db";
import { setupVideoPeople, seedSavedVideo } from "../../youtube/extraHelpers";
import { librarySource, translateCues } from "@/lib/media/insights/library";
import { db } from "@/db";
import { transcripts } from "@/db/schema";
import * as llm from "@/lib/llm";

beforeEach(() => resetDb());

test("any library item with a transcript is a source; a child who may not see it gets none", async () => {
  const { adult, child } = await setupVideoPeople();
  const id = seedSavedVideo();
  db.insert(transcripts).values({ id: "trn-fixture00001", libraryItemId: id, ownerId: adult.id, language: "en", currentRevision: 0, segments: JSON.stringify([{ id: "s1", start: 0, end: 4, text: "Plant the seeds." }]), speakers: "[]", vocabulary: "[]", provenance: JSON.stringify({ source_kind: "imported", engine: "test", model_id: "fixture" }), hlc: "1:0:aaaaaa" }).run();
  const source = librarySource(adult, id);
  expect(source?.title).toBe("Fixture video");
  expect(source?.cues).toEqual([{ start_s: 0, end_s: 4, text: "Plant the seeds." }]);
  db.update(transcripts).set({ libraryItemId: "media-missing00001" }).run();
  expect(librarySource(child, "media-missing00001")).toBeNull();
});

test("cues translate line for line, keeping times; a wrong count gives null", async () => {
  const { adult } = await setupVideoPeople();
  const cues = [{ start_s: 0, end_s: 2, text: "Hello." }, { start_s: 2, end_s: 4, text: "Goodbye." }];
  const model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify({ lines: ["Hola.", "Adiós."] }), model: "fixture" } }) as never);
  expect(await translateCues(adult, cues, "es")).toEqual([{ start_s: 0, end_s: 2, text: "Hola." }, { start_s: 2, end_s: 4, text: "Adiós." }]);
  model.mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify({ lines: ["Hola."] }), model: "fixture" } }) as never);
  expect(await translateCues(adult, cues, "es")).toBeNull();
  model.mockRestore();
});
