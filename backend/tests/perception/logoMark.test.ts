// PERCEPT-27: a taught logo is known on a different item by its described shape.
import { expect, test } from "bun:test";
import sharp from "sharp";
import { cropMark, describeMark, matchMark, type AskPicture } from "@/lib/perception/logoMark";

const picture = async () => new Uint8Array(await sharp({ create: { width: 400, height: 200, channels: 3, background: "#336" } }).jpeg().toBuffer());

/** A stand-in vision model: boxes a fixed area, describes it, and says yes only to a shape that mentions a swoosh. */
const ask: AskPicture = async (_jpeg, _system, question) => {
  if (question.startsWith("Box")) return '{"box":[250,250,750,750]}';
  if (question.startsWith("Describe")) return "One curved swoosh rising to a point.";
  if (question.startsWith("Which best")) return question.includes("swoosh") ? '{"choice":"A"}' : '{"choice":"F"}';
  return question.includes("swoosh") ? '{"same": true}' : '{"same": false}';
};

test("the mark is cut out of the picture at the boxed place", async () => {
  const crop = await sharp(await cropMark(await picture(), ask)).metadata();
  expect([crop.width, crop.height]).toEqual([600, 300]);
});

test("no box leaves the picture whole", async () => {
  const whole = await picture();
  expect(await cropMark(whole, async () => '{"box":null}')).toBe(whole);
});

test("a taught shape is matched by name, and other shapes are not", async () => {
  expect(await describeMark(await picture(), ask)).toBe("One curved swoosh rising to a point.");
  const known = [{ name: "Three Bars", shape: "three slanted bars" }, { name: "Juniper Athletics", shape: "One curved swoosh rising to a point." }];
  expect(await matchMark(await picture(), known, ask)).toBe("Juniper Athletics");
  expect(await matchMark(await picture(), known.slice(0, 1), ask)).toBeNull();
  expect(await matchMark(await picture(), known, async () => null)).toBeNull();
  // A yes that the forced choice does not confirm is not a match.
  expect(await matchMark(await picture(), known, async (j, sys, q) => (q.startsWith("Which best") ? '{"choice":"C"}' : ask(j, sys, q)))).toBeNull();
});
