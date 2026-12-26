// G14: the running line's clock counts time on this step; a session left over from long ago shows no clock instead of "55:27".
import { expect, test } from "bun:test";
import { stageStart } from "./SessionView";

const now = Date.parse("2026-12-25T12:00:00.000Z");
test("counts from the latest message", () => {
  expect(stageStart([{ created_at: "2026-12-25T10:00:00.000Z" }, { created_at: "2026-12-25T11:58:00.000Z" }], now)).toBe(Date.parse("2026-12-25T11:58:00.000Z"));
});
test("a step older than half an hour shows no clock", () => {
  expect(stageStart([{ created_at: "2026-12-25T11:00:00.000Z" }], now)).toBeUndefined();
});
