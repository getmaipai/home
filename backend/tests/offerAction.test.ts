import { expect, test } from "bun:test";
import { offerKey } from "@/lib/offerKey";

test("one offer per person and action", () => {
  expect(offerKey("person-1", "Send a  Message ")).toBe("person-1:send a message");
  expect(offerKey("", "x")).toBeNull();
  expect(offerKey("p", "   ")).toBeNull();
});
