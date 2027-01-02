import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../../reset-db";
import { setupVideoPeople } from "../../youtube/extraHelpers";
import { worthWithPromotion, applyPromotionChoice, setPromotionChoice, __resetPromotionForTests } from "@/lib/media/insights/promotion";
import * as llm from "@/lib/llm";

beforeEach(() => { resetDb(); __resetPromotionForTests(); });

const source = { title: "Bramble blender", duration: 100, description: "use code SAGE20", cues: [{ start_s: 0, end_s: 50, text: "Buy it." }] };

test("the watch rows carry the label with its reasons, and lists then follow the person's choice", async () => {
  const { adult } = await setupVideoPeople();
  const model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify({ verdict: "no", reason: "An ad.", sells_one_product: true, product: "Bramble blender" }), model: "fixture" } }) as never);
  const rows = await worthWithPromotion(adult, "youtube:aaaaaaaaaaa", source);
  expect(rows.map((row) => row.title)).toEqual(["no", "Promotes Bramble blender"]);
  expect(rows[1]?.text).toContain("discount code");
  model.mockRestore();
  const list = [{ id: "aaaaaaaaaaa" }, { id: "bbbbbbbbbbb" }];
  const key = (row: { id: string }) => `youtube:${row.id}`;
  expect(applyPromotionChoice(adult, list, key)).toEqual(list);
  setPromotionChoice(adult.id, "lower");
  expect(applyPromotionChoice(adult, list, key)).toEqual([list[1]!, list[0]!]);
  setPromotionChoice(adult.id, "hide");
  expect(applyPromotionChoice(adult, list, key)).toEqual([list[1]!]);
});
