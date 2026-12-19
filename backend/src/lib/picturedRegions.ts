// PLACE-06: a face in a picture or on a screen is never someone in the room (docs/design/place-memory-2026-12-15.md section 3.5;
// RULES.md Robot vision R3). Before face matching, the vision role boxes every screen, framed picture, poster, photograph and mirror,
// naming nothing and nobody, and those boxes are painted black. A picture that cannot be checked is not matched at all.
import sharp from "sharp";
import { complete, type LlmImagePart, type LlmMessage } from "@/lib/llm";
import { maskBoxes } from "@/lib/placeLookup";

const ROLE = "vision";
const TIMEOUT_MS = 20_000;
const OPTIONS = { max_tokens: 300, temperature: 0.1, thinking: false, dropReasoning: true } as const;
const SYSTEM = [
  "You are given one camera view of a room. Find flat images that appear inside it: screens, framed pictures, posters, printed photographs and mirrors.",
  "The view itself is not one of them, so never box the whole view; a real person, object or wall in the room is not one either.",
  'Answer with strict JSON only: {"boxes":[[x1,y1,x2,y2]]}, whole numbers from 0 to 1000. Name nothing and nobody. When there are none, answer {"boxes":[]}.',
].join(" ");

/** The boxes in the answer as fractions of the picture, or null when the answer is not the asked shape. A box with any number above 1 is
 * on the 0 to 1000 scale that was asked for; one with none is already fractions. */
export function parseBoxes(text: string): number[][] | null {
  try {
    const parsed = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim()) as { boxes?: unknown };
    if (!Array.isArray(parsed.boxes)) return null;
    const good = (box: unknown): box is number[] => Array.isArray(box) && box.length === 4 && box.every((n) => typeof n === "number" && n >= 0 && n <= 1000);
    // One bad box means the answer cannot be trusted to cover everything.
    if (!parsed.boxes.every(good)) return null;
    return (parsed.boxes as number[][]).map((box) => (box.some((n) => n > 1) ? box.map((n) => n / 1000) : box));
  } catch {
    return null;
  }
}

type Mask = (jpeg: Uint8Array) => Promise<Uint8Array | null>;
let forTests: Mask | null = null;
/** Test seam: the masked picture, without a Stack. */
export function __setPicturedForTests(fn: Mask | null): void {
  forTests = fn;
}

/** The picture with every screen, picture and mirror painted black, or null when that cannot be done. */
export async function maskPictured(jpeg: Uint8Array): Promise<Uint8Array | null> {
  if (forTests) return forTests(jpeg);
  try {
    const image: LlmImagePart = { id: "robot-camera", name: "camera", url: `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`, reservedTokens: 1500 };
    const messages: LlmMessage[] = [{ role: "system", content: SYSTEM }, { role: "user", content: "Mark the flat images.", images: [image] }];
    const result = await complete(ROLE, messages, { ...OPTIONS, timeoutMs: TIMEOUT_MS });
    if (!result.ok) return null;
    const boxes = parseBoxes(result.value.text);
    const { width, height } = await sharp(jpeg).metadata();
    if (!boxes || !width || !height) return null;
    return await maskBoxes(jpeg, boxes, width, height);
  } catch {
    return null;
  }
}
