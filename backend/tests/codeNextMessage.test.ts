import { expect, test } from "bun:test";
import { generateNextCodeMessage } from "@/lib/followUpSuggestions";

test("the next coding message is the model's one line, or nothing", async () => {
  expect(await generateNextCodeMessage("fix it", "fixed", async () => ({ ok: true, text: '{"next":" Run the tests "}' }))).toBe("Run the tests");
  expect(await generateNextCodeMessage("fix it", "fixed", async () => ({ ok: true, text: '{"next":""}' }))).toBeNull();
  expect(await generateNextCodeMessage("fix it", "fixed", async () => ({ ok: false, unavailable: true }))).toBeNull();
});
