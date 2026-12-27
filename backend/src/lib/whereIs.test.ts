import { beforeEach, expect, test } from "bun:test";
import { __recordWhereSighting, __resetWhereIsForTests, parseWhereTarget } from "@/lib/whereIs";
import { resetDb } from "../../tests/reset-db";

beforeEach(() => { resetDb(); __resetWhereIsForTests(); });

test("phase4 memory parses only known detector classes and remembered labels", () => {
  expect(parseWhereTarget("where is the TV?")).toBe("tv");
  expect(parseWhereTarget("where's my capital of France")).toBeNull();
  expect(parseWhereTarget("where is the capital of France")).toBeNull();
});

test("phase4 cameras keep Frigate sightings only in short-lived process memory", () => {
  __recordWhereSighting("tv", "camera.living_room", Date.now() - 601_000);
  expect(parseWhereTarget("where is our TV")).toBe("tv");
  __recordWhereSighting("person", "camera.living_room");
  expect(parseWhereTarget("where is the person")).toBe("person");
});

test("phase4 robot voice accepts a detector target without changing ordinary questions", () => {
  expect(parseWhereTarget("Where's the couch?")).toBe("couch");
  expect(parseWhereTarget("Where is France? ")).toBeNull();
});
