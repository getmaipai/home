// PERCEPT-35: an unknown robot says nothing, whatever it sees.
import { beforeEach, expect, test } from "bun:test";
import { __resetRemarksForTests, remarkOnScene } from "@/lib/perception/robotRemarks";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); __resetRemarksForTests(); });

test("no pet, or no such robot, means no remark", () => {
  expect(remarkOnScene("dev-none", ["chair"], false)).toBe(false);
  expect(remarkOnScene("dev-none", ["dog"], false)).toBe(false);
});
