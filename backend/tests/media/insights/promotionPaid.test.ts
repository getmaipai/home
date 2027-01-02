// A declared paid promotion and the crowd-marked sponsor share both reach the label.
import { beforeEach, expect, test } from "bun:test";
import { __resetFillerForTests, knownPaidPromotion, rememberPaidPromotion } from "@/lib/media/insights/filler";
import { __resetPromotionForTests, promotionRows } from "@/lib/media/insights/promotion";
import { resetDb } from "../../reset-db";
import { household } from "../../fixtures/adultLock";

beforeEach(() => { resetDb(); __resetFillerForTests(); __resetPromotionForTests(); });

test("the notice and the sponsor share are both named", async () => {
  const adult = (await household()).row("Marlow");
  rememberPaidPromotion("youtube:aaaaaaaaaaa", true);
  const rows = await promotionRows(adult, "youtube:aaaaaaaaaaa", { title: "Fixture", duration: 100, cues: [] }, { paidDisclosure: knownPaidPromotion("youtube:aaaaaaaaaaa"), segments: [{ kind: "sponsor", start_s: 0, end_s: 20 }, { kind: "selfpromo", start_s: 40, end_s: 45 }] });
  expect(rows[0]!.text).toContain("Paid promotion disclosed.");
  expect(rows[0]!.text).toContain("25%");
  rememberPaidPromotion("youtube:aaaaaaaaaaa", false);
  expect(knownPaidPromotion("youtube:aaaaaaaaaaa")).toBe(false);
});
