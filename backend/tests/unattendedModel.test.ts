// MODEL-BG-SPEC-01: only a model with a measured pass may run a turn nobody watches.
import { expect, test } from "bun:test";
import { modelAllowsBackgroundTurns } from "@/lib/schedules/backgroundTurns";
import { resetDb } from "./reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";

resetDb();

test("the measured household model may, an unmeasured one may not", async () => {
  setHouseholdSettingValue("chat.model_id", "qwen4-35b-a3b-heretic-v2-ud-q4-k-xl");
  expect(await modelAllowsBackgroundTurns()).toBe(true);
  setHouseholdSettingValue("chat.model_id", "some-other-model");
  expect(await modelAllowsBackgroundTurns()).toBe(false);
});
