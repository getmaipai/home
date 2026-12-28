import { expect, test } from "bun:test";
import { canonicalPlaceLabel } from "@/lib/placeLabels";

test("MacBook and laptop share the room landmark label", () => {
  expect(canonicalPlaceLabel("MacBook")).toBe(canonicalPlaceLabel("laptop"));
});
