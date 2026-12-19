// PLACE-06: the boxes the vision role marks are painted black before any face is matched; an unreadable answer matches nothing.
import { expect, test } from "bun:test";
import sharp from "sharp";
import { parseBoxes } from "@/lib/picturedRegions";
import { maskBoxes } from "@/lib/placeLookup";

test("parseBoxes reads the 0 to 1000 scale the vision model answers in, and refuses anything beyond it", () => {
  expect(parseBoxes('{"boxes": [[384, 175, 526, 339], [924, 30, 1000, 255]]}')).toEqual([[0.384, 0.175, 0.526, 0.339], [0.924, 0.03, 1, 0.255]]);
  expect(parseBoxes('{"boxes": [[384, 175, 1400, 339]]}')).toBeNull();
});

test("parseBoxes takes fractions too, and one bad box rejects the whole answer", () => {
  expect(parseBoxes('{"boxes":[[0.1,0.1,0.5,0.5]]}')).toEqual([[0.1, 0.1, 0.5, 0.5]]);
  expect(parseBoxes('```json\n{"boxes":[]}\n```')).toEqual([]);
  expect(parseBoxes('{"boxes":[[0.1,0.1,0.5,0.5],[1,2]]}')).toBeNull();
  expect(parseBoxes("there is a picture on the wall")).toBeNull();
});

test("a marked picture reaches face matching painted black", async () => {
  const jpeg = new Uint8Array(await sharp({ create: { width: 64, height: 32, channels: 3, background: "#808080" } }).jpeg().toBuffer());
  const { data, info } = await sharp(await maskBoxes(jpeg, parseBoxes('{"boxes":[[0,0,0.5,1]]}')!, 64, 32)).raw().toBuffer({ resolveWithObject: true });
  expect(data[(16 * info.width + 8) * info.channels]!).toBeLessThan(30);
  expect(data[(16 * info.width + 56) * info.channels]!).toBeGreaterThan(90);
});
