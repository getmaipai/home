import { expect, test } from "bun:test";
import { grantAllows } from "@/lib/grantAllows";

const now = Date.parse("2026-03-02T12:00:00.000Z");
const grant = { tools: ["calendar", "mail"], actions: ["list", "add"], expiresAt: "2026-03-03T00:00:00.000Z", revoked: false };
test("a hand-off grant covers only what it names, until it ends", () => {
  expect(grantAllows(grant, "calendar", "add", now)).toBe(true);
  expect(grantAllows(grant, "lists", "add", now)).toBe(false);
  expect(grantAllows(grant, "calendar", "remove", now)).toBe(false);
  expect(grantAllows({ ...grant, revoked: true }, "calendar", "add", now)).toBe(false);
  expect(grantAllows({ ...grant, expiresAt: "2026-03-02T11:00:00.000Z" }, "calendar", "add", now)).toBe(false);
  expect(grantAllows({ ...grant, expiresAt: "nonsense" }, "calendar", "add", now)).toBe(false);
  expect(grantAllows(null, "calendar", "add", now)).toBe(false);
});
