import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../../reset-db";
import { setupVideoPeople } from "../../youtube/extraHelpers";
import { cleanItemText, __resetTextCleanupForTests } from "@/lib/media/insights/textCleanup";
import * as llm from "@/lib/llm";

beforeEach(() => { resetDb(); __resetTextCleanupForTests(); });

test("a cleaned title survives a restart (memory cleared) without a second model call", async () => {
  const { adult } = await setupVideoPeople();
  const model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify({ title: "Calm title", description: "Calm." }), model: "fixture" } }) as never);
  const item = { source: "podcast", id: "ep-1", title: "WOW!!!", description: "d" };
  await cleanItemText(adult, item);
  __resetTextCleanupForTests();
  expect((await cleanItemText(adult, item)).title).toBe("Calm title");
  expect(model).toHaveBeenCalledTimes(1);
  model.mockRestore();
});
