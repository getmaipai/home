// A thumbnail or channel picture is asked of the Stack once and then served from this hub's disk, so a list scrolls
// without a second request. Only a picture someone is looking at is ever asked for: no warming, no refresh, no retry.
import { copyFile, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { classDir, tier1PackageDataDir } from "@/lib/paths";
import { getStackClient } from "@/lib/stackEngine";
import { makeDir } from "@/lib/classFolders";

const KEEP_MS = 30 * 86_400_000;
export const PICTURE_MAX_AGE_S = KEEP_MS / 1000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const savedFolder = (): string => join(tier1PackageDataDir("video"), "saved-pictures");
const TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** Copies the picture that came with a saved video. Never fails the save: a missing picture is only a missing picture. */
export async function keepYouTubePicture(id: string, source: string | null | undefined): Promise<void> {
  const type = TYPES[source?.split(".").pop()?.toLowerCase() ?? ""];
  if (!source || !type || !ID.test(id)) return;
  try {
    makeDir(savedFolder(), { recursive: true });
    const file = join(savedFolder(), `video-${id}`);
    await copyFile(source, file);
    await writeFile(`${file}.type`, type);
  } catch { /* the saved video still stands */ }
}

export type Picture = { bytes: Uint8Array; contentType: string };
const asking = new Map<string, Promise<Picture | null>>();

async function load(kind: "video" | "channel" | "banner", id: string, frame: boolean): Promise<Picture | null> {
  // A saved copy kept the uploader's picture, so a still is asked for like any other.
  if (kind === "video" && !frame) {
    const kept = join(savedFolder(), `video-${id}`);
    try { return { bytes: await readFile(kept), contentType: await readFile(`${kept}.type`, "utf8") }; } catch { /* not a saved copy */ }
  }
  const folder = join(classDir("cache"), "youtube-pictures");
  const file = join(folder, `${kind}-${id}${frame ? "-frame" : ""}`);
  let old: Picture | null = null;
  try {
    const kept = { bytes: await readFile(file), contentType: await readFile(`${file}.type`, "utf8") };
    if (Date.now() - (await stat(file)).mtimeMs < KEEP_MS) return kept;
    old = kept;
  } catch { /* not kept yet */ }
  // A Stack that is not set up, is older or refuses is the same as no picture.
  const image = await (async () => getStackClient().youtubeImage?.({ kind, id, ...(frame ? { frame } : {}) }))().catch(() => undefined);
  if (!image || !/^image\/[a-z+.-]+$/.test(image.contentType)) return old;
  try {
    makeDir(folder, { recursive: true });
    await writeFile(`${file}.type`, image.contentType);
    await writeFile(`${file}.part`, image.bytes);
    await rename(`${file}.part`, file);
  } catch { /* a full or read-only disk still shows the picture */ }
  return image;
}

/** Callers pass the gate first: this only fetches and keeps. */
export function youtubePictureBytes(kind: "video" | "channel" | "banner", id: string, frame = false): Promise<Picture | null> {
  if (!ID.test(id)) return Promise.resolve(null);
  const key = `${kind}-${id}-${frame}`;
  let pending = asking.get(key);
  if (!pending) {
    pending = load(kind, id, frame).finally(() => asking.delete(key));
    asking.set(key, pending);
  }
  return pending;
}
