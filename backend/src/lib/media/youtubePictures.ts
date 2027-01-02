// A thumbnail or channel picture is asked of the Stack once and then served from this hub's disk, so a list scrolls
// without a second request. Only a picture someone is looking at is ever asked for: no warming, no refresh, no retry.
import { mkdirSync } from "node:fs";
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { classDir } from "@/lib/paths";
import { getStackClient } from "@/lib/stackEngine";

const KEEP_MS = 30 * 86_400_000;
export const PICTURE_MAX_AGE_S = KEEP_MS / 1000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export type Picture = { bytes: Uint8Array; contentType: string };
const asking = new Map<string, Promise<Picture | null>>();

async function load(kind: "video" | "channel", id: string): Promise<Picture | null> {
  const folder = join(classDir("cache"), "youtube-pictures");
  const file = join(folder, `${kind}-${id}`);
  let old: Picture | null = null;
  try {
    const kept = { bytes: await readFile(file), contentType: await readFile(`${file}.type`, "utf8") };
    if (Date.now() - (await stat(file)).mtimeMs < KEEP_MS) return kept;
    old = kept;
  } catch { /* not kept yet */ }
  // A Stack that is not set up, is older or refuses is the same as no picture.
  const image = await (async () => getStackClient().youtubeImage?.({ kind, id }))().catch(() => undefined);
  if (!image || !/^image\/[a-z+.-]+$/.test(image.contentType)) return old;
  try {
    mkdirSync(folder, { recursive: true });
    await writeFile(`${file}.type`, image.contentType);
    await writeFile(`${file}.part`, image.bytes);
    await rename(`${file}.part`, file);
  } catch { /* a full or read-only disk still shows the picture */ }
  return image;
}

/** Callers pass the gate first: this only fetches and keeps. */
export function youtubePictureBytes(kind: "video" | "channel", id: string): Promise<Picture | null> {
  if (!ID.test(id)) return Promise.resolve(null);
  const key = `${kind}-${id}`;
  let pending = asking.get(key);
  if (!pending) {
    pending = load(kind, id).finally(() => asking.delete(key));
    asking.set(key, pending);
  }
  return pending;
}
