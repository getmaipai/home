// PERCEPT-28 part 3: who is that? The screen is sorted first (media, private or unsure), the largest face is taken, and the performer recall
// decides whether the household already knows them or the cast of the title names them. Only the title travels as words; headshot buffers are
// dropped by identifyPerformer once their face vector exists.
import sharp from "sharp";
import type { PersonRow } from "@/types";
import type { AgeBand } from "@/lib/ageBand";
import { isAdultBand } from "@/lib/audience";
import { askPictureBytes } from "@/lib/chatPictures";
import { detectFaces, embedFace } from "@/lib/pictures/likeness/faces";
import { recallPerformerPrint, rememberPerformerPrint } from "@/lib/biometricPrints";
import { identifyPerformer } from "@/lib/perception/performer";
import { castOf, headshot } from "@/lib/perception/castSource";
import { listCameras, pictureFrom, requireAdultActor } from "@/lib/perception/cameraSource";
import { loadPictureParts, VISION_PICTURE_TOKENS } from "@/lib/chatPictures";
import { latestPictureId } from "@/lib/pictures/editTool";
import { getHouseholdSettingValue } from "@/lib/settings";

export interface WhoIsThatInput {
  /** The person asking: only an adult may work with a camera, so only an adult gets an answer. */
  actor: PersonRow;
  band: AgeBand;
  /** What the screen says the show is, in words. */
  title: string;
  /** The picture as it arrived (any image format). */
  picture: Uint8Array;
  /** Whether the winning face may be remembered for next time. */
  keep: boolean;
}

export interface WhoIsThatDeps {
  /** The screen's kind in one word: media, private or unsure. */
  classify(picture: Uint8Array): Promise<string | null>;
  recall(face: Float32Array): { name: string; similarity: number } | null;
  castOf(title: string): Promise<string[]>;
  headshot(name: string): Promise<Uint8Array | null>;
  faceOf(picture: Uint8Array): Promise<Float32Array | null>;
  remember(name: string, face: Float32Array): void;
  maySearch(): boolean;
}

const CLASSIFY_SYSTEM = "You sort one picture for a home companion. Answer with exactly one word: media only when the picture is a frame from a film, television show or published video, or shows a screen playing one; private when it shows messages, mail, accounts, documents or passwords, or a person or room that is not part of such a work, such as a family photo or a snapshot taken at home; unsure when you cannot tell.";
const CLASSIFY_QUESTION = "What kind of picture is this? Answer with one word.";

async function toPng(picture: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await sharp(picture).png().toBuffer());
}

/** The largest face in the picture, as a vector, or null when there is no face to take. */
async function largestFace(picture: Uint8Array): Promise<Float32Array | null> {
  const faces = await detectFaces(picture);
  if (!faces.ok || faces.value.length === 0) return null;
  const area = (face: { bbox: [number, number, number, number] }) => face.bbox[2] * face.bbox[3];
  const largest = [...faces.value].sort((a, b) => area(b) - area(a))[0]!;
  const embedded = await embedFace(picture, largest);
  return embedded.ok ? embedded.value : null;
}

function defaultDeps(input: WhoIsThatInput): WhoIsThatDeps {
  return {
    classify: async (picture) => askPictureBytes(picture, "image/png", CLASSIFY_SYSTEM, CLASSIFY_QUESTION),
    recall: recallPerformerPrint,
    castOf,
    headshot,
    faceOf: largestFace,
    remember: (name, face) => { rememberPerformerPrint(input.actor, { name, embedding: face }); },
    // A home that turned web search off sends no title out: only performers already remembered can be named.
    maySearch: () => getHouseholdSettingValue("chat.search_assist") !== "off",
  };
}

/** Answers who is on the screen. A child is told an adult has to ask; a private or unsure screen gets no naming and nothing else happens;
 * a media screen ends in the person's name or in a plain "cannot tell". */
export async function whoIsThat(input: WhoIsThatInput, deps: WhoIsThatDeps = defaultDeps(input)): Promise<string> {
  if (!isAdultBand(input.band)) return "Only an adult can ask this one. Ask a grown-up in the house to look with you.";

  let png: Uint8Array;
  try {
    png = await toPng(input.picture);
  } catch {
    return "I could not read that picture. Send it again as a photo.";
  }

  const said = (await deps.classify(png))?.trim().toLowerCase().split(/\s+/)[0] ?? "";
  const screen = said === "media" ? "media" : said === "unsure" ? "unsure" : "private";
  if (screen !== "media") return "This does not look like a media screen, so I will not name anyone from it.";

  const face = await deps.faceOf(png);
  if (!face) return "I cannot see a face in this picture, so I cannot tell who it is.";

  const match = await identifyPerformer(
    { face, screen, titleWords: input.title },
    {
      recall: deps.recall,
      castOf: deps.castOf,
      headshot: deps.headshot,
      faceOf: deps.faceOf,
      // Keeping is the asker's choice: with it off, nothing is stored even when a name wins.
      remember: (name, face) => { if (input.keep) deps.remember(name, face); },
      maySearch: deps.maySearch,
    },
  );
  return match ? `That looks like ${match.name}.` : "I cannot tell who that is.";
}

/** The `who_is_that` offer gate: an adult on an adult turn who has something to look at. */
export function whoIsThatAllowed(actor: PersonRow, band: AgeBand, hasPicture: boolean): boolean {
  return isAdultBand(band) && requireAdultActor(actor).ok && (hasPicture || listCameras().length > 0);
}

/** One `who_is_that` tool call. A camera's picture may be remembered; an upload teaches Home nothing (rule I8). */
export async function runWhoIsThat(
  input: { actor: PersonRow; band: AgeBand; title: string; camera: string; conversationId: string; temporary: boolean },
  look: (seen: WhoIsThatInput) => Promise<string> = (seen) => whoIsThat(seen),
): Promise<string> {
  if (!input.title) return "Say which show or film is on, and I can check its cast.";
  const cameras = listCameras();
  const pictureId = input.camera ? null : latestPictureId(input.actor, input.conversationId, input.temporary);
  const camera = input.camera || (!pictureId && cameras.length === 1 ? cameras[0]! : "");
  if (camera) {
    if (!cameras.includes(camera)) return `There is no camera called ${camera}. An owner or admin can add one in Settings, then Integrations.`;
    const taken = await pictureFrom(input.actor, camera);
    if (!taken.ok) return taken.error;
    return look({ actor: input.actor, band: input.band, title: input.title, picture: taken.value.bytes, keep: true });
  }
  if (!pictureId) return cameras.length > 1 ? `Name which camera to look through. This home has these: ${cameras.join(", ")}.` : "Send a picture of the screen, then ask again.";
  const loaded = loadPictureParts(input.actor, input.conversationId, input.temporary, [{ id: pictureId, name: "picture", media_type: "image/jpeg", width: 1, height: 1 }], VISION_PICTURE_TOKENS);
  const url = loaded.parts[0]?.url;
  if (!url) return "I could not open that picture. Send it again.";
  return look({ actor: input.actor, band: input.band, title: input.title, picture: new Uint8Array(Buffer.from(url.slice(url.indexOf(",") + 1), "base64")), keep: false });
}
