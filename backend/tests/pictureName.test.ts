import { expect, test } from "bun:test";
import { pictureName } from "@/lib/pictures/pictureName";

test("a picture is titled from the person's words, numbered when a job made several", () => {
  expect(pictureName("A red kite over a green field")).toBe("A red kite over a green field");
  expect(pictureName("Create a head-and-shoulders portrait of a lighthouse keeper, centered, facing forward", 1, 4)).toBe("a lighthouse keeper (2)");
  expect(pictureName("  ")).toBe("Generated picture");
  expect(pictureName("x".repeat(100)).length).toBe(60);
});
