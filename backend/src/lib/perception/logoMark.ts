// PERCEPT-27: a taught logo is known again on a different item. The picture vector compares whole scenes, so a mark on another
// garment never matches it (measured 2026-12-19: 0.56 to 0.76 across three shirts, 0.29 to 0.59 on crops, against a 0.85 bar).
// Instead the local vision model boxes the mark, puts its shape into words when it is taught, and later checks a new crop against
// those words. Only the words are kept; nothing leaves this machine and no picture is stored.
import sharp from "sharp";

/** One question to the local vision model about one JPEG; null when it cannot look. */
export type AskPicture = (jpeg: Uint8Array, system: string, question: string) => Promise<string | null>;

const SYSTEM = "You look at one picture and answer exactly in the form asked. Name no people and no brands.";
const LOCATE = 'Box the brand logo or emblem in this picture. Answer with strict JSON only: {"box":[x1,y1,x2,y2]}, whole numbers from 0 to 1000, or {"box":null} when there is none.';
const DESCRIBE = "Describe only the shape of the logo mark in this picture in one sentence: its strokes, curves, points and direction. Do not mention color, background, material or any brand name.";

/** The mark cut out of the picture, or the whole picture when the model boxes nothing usable. */
export async function cropMark(jpeg: Uint8Array, ask: AskPicture): Promise<Uint8Array> {
  const said = await ask(jpeg, SYSTEM, LOCATE);
  const found = said?.match(/\[\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\]/);
  if (!found) return jpeg;
  const [x1, y1, x2, y2] = found.slice(1).map((n) => Math.min(1000, Number(n))) as [number, number, number, number];
  const { width, height } = await sharp(jpeg).metadata();
  if (!width || !height || x2 <= x1 || y2 <= y1) return jpeg;
  const left = Math.floor((x1 / 1000) * width);
  const top = Math.floor((y1 / 1000) * height);
  const w = Math.min(width - left, Math.ceil(((x2 - x1) / 1000) * width));
  const h = Math.min(height - top, Math.ceil(((y2 - y1) / 1000) * height));
  if (w < 8 || h < 8) return jpeg;
  return new Uint8Array(await sharp(jpeg).extract({ left, top, width: w, height: h }).resize({ width: 600 }).jpeg({ quality: 90 }).toBuffer());
}

/** The mark's shape in one sentence, or null when the model cannot say. */
export async function describeMark(jpeg: Uint8Array, ask: AskPicture): Promise<string | null> {
  const said = (await ask(await cropMark(jpeg, ask), SYSTEM, DESCRIBE))?.trim();
  return said ? said.slice(0, 480) : null;
}

/** The first remembered logo whose described shape the mark in this picture has, or null. Only a plain yes counts. */
export async function matchMark(jpeg: Uint8Array, known: ReadonlyArray<{ name: string; shape: string }>, ask: AskPicture): Promise<string | null> {
  if (known.length === 0) return null;
  const crop = await cropMark(jpeg, ask);
  for (const logo of known) {
    // Having the model put this picture's shape into words first, and refusing look-alikes, removed the false matches (a spray bottle, a
    // crescent) that a bare yes or no gave live on 2026-12-19.
    const question = `A remembered logo mark has this shape: "${logo.shape}"\nLook at the logo in the picture. First write what the shape in THIS picture is, then judge. A mark is the same only when its outline, number of parts, thick end, thin end and direction all agree; merely being curved or pointed is not enough, and a picture of an object, food or plain text is not a mark. Color does not matter. Answer with strict JSON only: {"here": "<shape here>", "same": true or false}. When unsure, false.`;
    const said = await ask(crop, SYSTEM, question);
    if (!said || !/"same"\s*:\s*true/.test(said)) continue;
    // A second, forced choice against everyday look-alikes has to agree (bench 2026-12-19: it removed the spray and crescent matches).
    const choice = await ask(crop, SYSTEM, `Which best matches the main thing in this picture? A) a logo mark with this shape: "${logo.shape}" B) a crescent moon C) a bottle, package or other physical object D) a check mark E) a wavy or straight line F) some other logo or symbol. Answer with strict JSON only: {"choice":"A"}.`);
    if (choice && /"choice"\s*:\s*"A"/.test(choice)) return logo.name;
  }
  return null;
}
