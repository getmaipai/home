// FILM-SHEETS-04: the Elements detail page's sheet section: Make sheet (four takes, time in plain words), the take strip with Use this one, run in the background.
import { beforeEach, describe, expect, test } from "bun:test";
import sharp from "sharp";
import { storeFile } from "@/lib/attachments";
import { createMediaSubject } from "@/lib/mediaSubjects";
import { __setTakeToolsForTests, pickSheetTake, type TakeTools } from "@/lib/characterSheet";
import { elementSheetMakers, elementSheetStatus, elementSheetTakes, runSheetJob, sheetJobState, sheetTimeWords, __waitSheetJobsForTests } from "@/lib/elementSheets";
import { elementsAppData } from "@/lib/elementsApp";
import { resetDb } from "./reset-db";
import { owner } from "./support/testAuth";
import type { PersonRow } from "@/types";

const solid = async (shade: number) => new Uint8Array(await sharp({ create: { width: 64, height: 36, channels: 3, background: { r: shade, g: 90, b: 30 } } }).png().toBuffer());
async function photo(actor: PersonRow, shade: number): Promise<string> {
  const stored = storeFile(actor, { conversationId: null, turnId: null, mediaType: "image/png", bytes: await solid(shade), provenance: "composer:upload", retention: "kept", name: `p${shade}.png` });
  if (!stored.ok) throw new Error(stored.error);
  return stored.value.id;
}
let n = 0;
const tools: TakeTools = { makeTake: async () => { n += 1; return { bytes: await solid(100 + n), mediaType: "image/png" }; } };
beforeEach(() => { resetDb(); n = 0; __setTakeToolsForTests(tools); });

test("time is about a minute a take, in plain words", () => {
  expect(sheetTimeWords(1)).toBe("about 1 min");
  expect(sheetTimeWords(4)).toBe("about 4 min");
});

describe("the sheet section", () => {
  test("a character offers Make sheet with its time, and Make the sheet again once it has one", async () => {
    const { row: sage } = await owner();
    const who = createMediaSubject(sage, { name: "Rover", kind: "character", look: "a friendly home robot", referenceIds: [await photo(sage, 40)] });
    const first = elementSheetMakers(sage, who.id);
    expect(first.map((r) => r.title)).toEqual(["Make sheet"]);
    expect(first[0]!.subtitle).toContain("about 4 min");
    await runSheetJob(sage, who.id, { takes: 1 });
    await __waitSheetJobsForTests();
    const take = elementSheetTakes(sage, who.id)[0]!;
    expect(take.subtitle).toBe("Use this one");
    await pickSheetTake(sage, who.id, take.id);
    expect(elementSheetMakers(sage, who.id).map((r) => r.title)).toEqual(["Make the sheet again"]);
    expect(elementSheetTakes(sage, who.id)).toHaveLength(0);
  });
  test("a place or prop is not offered (places use the existing look capture)", async () => {
    const { row: sage } = await owner();
    const place = createMediaSubject(sage, { name: "Shed", kind: "place", look: "a garden shed" });
    expect(elementSheetMakers(sage, place.id)).toEqual([]);
  });
  test("a make runs in the background, reports its state, refuses a second at once, and the page reads the data ids", async () => {
    const { row: sage } = await owner();
    const who = createMediaSubject(sage, { name: "Rover", kind: "character", look: "a robot", referenceIds: [await photo(sage, 40)] });
    expect((await runSheetJob(sage, who.id, { takes: 2 })).ok).toBe(true);
    expect(sheetJobState(who.id)?.state).toBe("running");
    expect(elementSheetStatus(sage, who.id)[0]!.title).toBe("Making the sheet");
    expect((await runSheetJob(sage, who.id, {})).ok).toBe(false);
    await __waitSheetJobsForTests();
    expect(sheetJobState(who.id)?.state).toBe("done");
    expect(elementSheetTakes(sage, who.id)).toHaveLength(2);
    expect((elementsAppData(sage, "element-sheet-takes", { id: who.id }) as unknown[]).length).toBe(2);
    expect(Array.isArray(elementsAppData(sage, "element-sheet-makers", { id: who.id }))).toBe(true);
  });
  test("a refusal from the take tool is shown as a plain line", async () => {
    const { row: sage } = await owner();
    __setTakeToolsForTests({ makeTake: async () => { throw new Error("That picture was held back."); } });
    const who = createMediaSubject(sage, { name: "Rover", kind: "character", look: "a robot", referenceIds: [await photo(sage, 40)] });
    await runSheetJob(sage, who.id, {});
    await __waitSheetJobsForTests();
    expect(sheetJobState(who.id)).toMatchObject({ state: "failed", line: "That picture was held back." });
    expect(elementSheetStatus(sage, who.id)[0]!.subtitle).toBe("That picture was held back.");
  });
});
