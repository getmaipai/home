import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../tests/reset-db";
import { __resetPriorCacheForTests, __priorRequestCountForTests, priorFor, rememberPrior, requestUnknownPrior } from "./placeLabels";

beforeEach(() => { resetDb(); __resetPriorCacheForTests(); });

test("unknown priors persist across an in-memory restart and suppress another model request", () => {
  rememberPrior("remote control", { height: "low", companions: ["couch"] });
  __resetPriorCacheForTests();
  expect(priorFor("remote control")).toEqual({ height: "low", companions: ["couch"], avoid: [], rivals: [] });
  requestUnknownPrior("remote control");
  expect(__priorRequestCountForTests()).toBe(0);
});
