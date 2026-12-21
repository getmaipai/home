import { expect, test } from "bun:test";
import { argsCarryPrivateDetails } from "@/lib/fetchPrivacy";

const private_ = ["Sage Marlow"];

test("an address argument the model built from a private detail is held", () => {
  expect(argsCarryPrivateDetails({ url: "https://example.com/find?name=sage+marlow" }, private_, ["find a kettle"])).toBe(true);
  expect(argsCarryPrivateDetails({ items: [{ link: "https://example.com/sage-marlow" }] }, private_, ["find a kettle"])).toBe(true);
});

test("the person's own words, plain addresses and non-address text pass", () => {
  expect(argsCarryPrivateDetails({ url: "https://example.com/sage-marlow" }, private_, ["open the page about Sage Marlow"])).toBe(false);
  expect(argsCarryPrivateDetails({ url: "https://example.com/kettles" }, private_, ["find a kettle"])).toBe(false);
  expect(argsCarryPrivateDetails({ note: "tell Sage Marlow dinner is ready", count: 2 }, private_, ["tell them"])).toBe(false);
});
