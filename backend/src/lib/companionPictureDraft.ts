// COMP-17: "Make from a picture". One picture (or one frame of a short video) goes to the Stack's vision role with a fixed typed-output
// instruction; the answer is code-checked field by field and falls back to a fixed editable draft. Nothing is stored or logged here: the
// bytes live only for this call, and nothing identifies a person by name.
import sharp from "sharp";
import { complete } from "@/lib/llm";
import { chatModelReadsPictures } from "@/lib/chatPictures";
import { markChatReaderUnusable, pictureReader } from "@/lib/pictures/ageCheck";

export const draftPlainText = (value: unknown, max: number, allowEmpty = false): value is string => typeof value === "string" && value.length <= max && (allowEmpty || value.trim().length > 0) && !/[\u0000-\u001f<>]/.test(value) && !/https?:\/\/|www\.|\b[\w.-]+\.[a-z]{2,}\b/i.test(value);

export const FORMALITY = ["casual", "neutral", "formal"] as const;
export const COMPLEXITY = ["simple", "standard", "advanced"] as const;
export const ENGAGEMENT = ["brief", "balanced", "curious"] as const;
export const FILLER = ["none", "light", "frequent"] as const;

export type PictureDraft = { display_name: string; tagline: string; formality: (typeof FORMALITY)[number]; complexity: (typeof COMPLEXITY)[number]; engagement: (typeof ENGAGEMENT)[number]; filler_density: (typeof FILLER)[number]; palette: string[] };

export const PICTURE_DRAFT_FALLBACK: PictureDraft = { display_name: "New friend", tagline: "A thoughtful companion", formality: "neutral", complexity: "standard", engagement: "balanced", filler_density: "light", palette: [] };

const schema = { name: "companion_picture_draft", strict: true, schema: { type: "object", additionalProperties: false, required: ["display_name", "tagline", "formality", "complexity", "engagement", "filler_density", "palette"], properties: {
  display_name: { type: "string" }, tagline: { type: "string" },
  formality: { type: "string", enum: [...FORMALITY] }, complexity: { type: "string", enum: [...COMPLEXITY] },
  engagement: { type: "string", enum: [...ENGAGEMENT] }, filler_density: { type: "string", enum: [...FILLER] },
  palette: { type: "array", minItems: 3, maxItems: 3, items: { type: "string" } },
} } } as const;

const PROMPT = "Look at the picture and invent a companion character from what is visible: its look, mood and style. Return only the required JSON object. display_name is one plain made-up first name of at most 12 letters, never the name of a real person or character. tagline is one plain sentence of at most 80 characters. Pick the four trait values that fit the look and mood. palette is exactly three hex colours like #A1B2C3 taken from the picture. Never name or identify anyone, include no URLs, and write no length instructions.";

let completion = complete, injected = false;
/** Test seam: replace the model call; the vision role is then taken as ready. */
export function __setPictureDraftCompletionForTests(fn: typeof complete | undefined): void { completion = fn ?? complete; injected = Boolean(fn); }

const oneOf = <T extends string>(value: unknown, values: readonly T[], fallback: T): T => typeof value === "string" && values.includes(value as T) ? value as T : fallback;

/** Code-check a model answer field by field; every bad field becomes the fixed default, never an error. */
export function checkPictureDraft(raw: unknown): PictureDraft {
  const fb = PICTURE_DRAFT_FALLBACK;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...fb };
  const r = raw as Record<string, unknown>;
  const name = typeof r.display_name === "string" && /^\p{L}{1,12}$/u.test(r.display_name.trim()) ? r.display_name.trim() : fb.display_name;
  const tagline = draftPlainText(r.tagline, 80) ? r.tagline.trim() : fb.tagline;
  const palette = Array.isArray(r.palette) ? r.palette.filter((c): c is string => typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c)).map((c) => c.toUpperCase()).slice(0, 3) : [];
  return { display_name: name, tagline, formality: oneOf(r.formality, FORMALITY, fb.formality), complexity: oneOf(r.complexity, COMPLEXITY, fb.complexity), engagement: oneOf(r.engagement, ENGAGEMENT, fb.engagement), filler_density: oneOf(r.filler_density, FILLER, fb.filler_density), palette: palette.length === 3 ? palette : [] };
}

/** The decoded picture to a draft. `source` says whether the model answered or the fixed fallback was used. */
export async function draftFromPicture(image: Uint8Array): Promise<{ draft: PictureDraft; source: "model" | "default" }> {
  const fallback = { draft: { ...PICTURE_DRAFT_FALLBACK }, source: "default" as const };
  try {
    const jpeg = await sharp(image, { failOn: "error", limitInputPixels: 40_000_000 }).rotate().flatten({ background: "white" }).resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    const capability = injected ? { pictureTokensMax: null } : await chatModelReadsPictures();
    let role = injected ? "vision" as const : await pictureReader();
    if (!role) return fallback;
    const ask = (reader: "chat" | "vision") => completion(reader, [{ role: "user", content: PROMPT, images: [{ id: "companion-draft", name: "picture", url: `data:image/jpeg;base64,${jpeg.toString("base64")}`, reservedTokens: reader === "chat" ? (capability.pictureTokensMax ?? 2560) : 2560 }] }], { temperature: 0.4, max_tokens: 220, thinking: false, dropReasoning: true, response_format: { type: "json_schema", json_schema: schema } });
    let result = await ask(role);
    if (!result.ok && role === "chat") { markChatReaderUnusable(); role = await pictureReader(); if (role && role !== "chat") result = await ask(role); }
    if (!result.ok) return fallback;
    return { draft: checkPictureDraft(JSON.parse(result.value.text)), source: "model" };
  } catch { return fallback; }
}
