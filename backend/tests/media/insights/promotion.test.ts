import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../../reset-db";
import { setupVideoPeople } from "../../youtube/extraHelpers";
import { promotionCheck, promotionChoice, setPromotionChoice } from "@/lib/media/insights/promotion";
import * as llm from "@/lib/llm";

beforeEach(() => resetDb());

const base = { title: "I tried the Bramble blender", duration: 100, description: "Get it: https://example.com/b?aff=7 use code SAGE20", cues: [{ start_s: 0, end_s: 90, text: "Buy the Bramble blender today." }] };
const reply = (value: unknown) => spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify(value), model: "fixture" } }) as never);

test("names the product and shows every reason", async () => {
  const { adult } = await setupVideoPeople();
  const model = reply({ sells_one_product: true, product: "Bramble blender" });
  const out = await promotionCheck({ person: adult, source: base, paidDisclosure: true, segments: [{ kind: "sponsor", start_s: 0, end_s: 30 }] });
  expect(out?.product).toBe("Bramble blender");
  expect(out?.label).toContain("Bramble blender");
  expect(out?.reasons.length).toBe(5);
  model.mockRestore();
});

test("no signal gives no label", async () => {
  const { adult } = await setupVideoPeople();
  const model = reply({ sells_one_product: false, product: "" });
  expect(await promotionCheck({ person: adult, source: { ...base, description: "" } })).toBeNull();
  model.mockRestore();
});

test("each person chooses label (default), lower or hide", async () => {
  const { adult, child } = await setupVideoPeople();
  expect(promotionChoice(adult.id)).toBe("label");
  setPromotionChoice(adult.id, "hide");
  expect(promotionChoice(adult.id)).toBe("hide");
  expect(promotionChoice(child.id)).toBe("label");
});
