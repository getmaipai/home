import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../../reset-db";
import { setupVideoPeople } from "../../youtube/extraHelpers";
import { cleanItemText, __resetTextCleanupForTests } from "@/lib/media/insights/textCleanup";
import * as llm from "@/lib/llm";

beforeEach(() => { resetDb(); __resetTextCleanupForTests(); });

const item = { source: "podcast", id: "ep-1", title: "YOU WON'T BELIEVE THIS!!!", description: "Real talk.\nBuy at https://example.com/x?ref=1" };
const reply = (value: unknown) => spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify(value), model: "fixture" } }) as never);

test("cleans any item, keeps the original, and asks the model once per item", async () => {
  const { adult } = await setupVideoPeople();
  const model = reply({ title: "A talk about gardens", description: "Real talk." });
  const first = await cleanItemText(adult, item);
  expect(first).toEqual({ title: "A talk about gardens", description: "Real talk.", original: { title: item.title, description: item.description }, rewritten: true, hashtags: [], mentions: [] });
  expect(await cleanItemText(adult, item)).toEqual(first);
  expect(model).toHaveBeenCalledTimes(1);
  await cleanItemText(adult, { ...item, title: "Changed" });
  expect(model).toHaveBeenCalledTimes(2);
  model.mockRestore();
});

test("a failed model keeps the original title and strips links from the description", async () => {
  const { adult } = await setupVideoPeople();
  const model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: false }) as never);
  const out = await cleanItemText(adult, item);
  expect(out.title).toBe(item.title);
  expect(out.description).not.toContain("http");
  expect(out.rewritten).toBe(false);
  model.mockRestore();
});
