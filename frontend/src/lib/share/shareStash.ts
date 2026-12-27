// Something shared into the installed app from another app (the manifest's `share_target`). The service worker keeps the POST
// here just long enough for the chat page to put it in the composer; nothing is sent to the hub until the person presses send,
// through the same composer and attachment adapter as any other upload (same size limits and age gates). The share is tied to
// the person who was signed in when it arrived: nobody else can take it, sign-out clears it, and it expires after ten minutes.
const CACHE = "maipai-share-v1";
const META = "/__share/meta";
export const SHARE_TTL_MS = 10 * 60_000;
const MAX_FILES = 10;
/** The largest attachment the chat accepts (documents); anything bigger is kept as a name only, so the composer can refuse it. */
const MAX_FILE_BYTES = 50 * 1024 * 1024;

export interface SharedContent { text: string; files: File[] }
interface Meta { owner: string; at: number; text: string; files: Array<{ name: string; type: string }> }

const fileKey = (index: number) => `/__share/file/${index}`;

export async function clearShare(store: CacheStorage = caches): Promise<void> {
  await store.delete(CACHE);
}

/** Keeps the share for `owner` (the signed-in person's bucket). False, keeping nothing, when nobody is signed in or there is nothing in it. */
export async function stashShare(form: FormData, owner: string | null, store: CacheStorage = caches, now = Date.now()): Promise<boolean> {
  await clearShare(store);
  if (!owner) return false;
  const lines: string[] = [];
  for (const field of ["title", "text", "url"]) {
    const value = form.get(field);
    // Android often repeats the link inside the text.
    if (typeof value === "string" && value.trim() && !lines.some((line) => line.includes(value.trim()))) lines.push(value.trim());
  }
  const files = form.getAll("files").filter((f): f is File => typeof f !== "string").slice(0, MAX_FILES);
  if (lines.length === 0 && files.length === 0) return false;
  const cache = await store.open(CACHE);
  const meta: Meta = { owner, at: now, text: lines.join("\n"), files: [] };
  for (const [index, file] of files.entries()) {
    if (file.size > MAX_FILE_BYTES) continue;
    await cache.put(fileKey(index), new Response(file));
    meta.files.push({ name: file.name, type: file.type });
  }
  await cache.put(META, new Response(JSON.stringify(meta)));
  return true;
}

/** Takes the waiting share once. Another person's, or an old one, is dropped unread. */
export async function takeShare(personId: string, store: CacheStorage = caches, now = Date.now()): Promise<SharedContent | null> {
  const cache = await store.open(CACHE);
  const stored = await cache.match(META);
  if (!stored) return null;
  const meta = (await stored.json()) as Meta;
  let share: SharedContent | null = null;
  if (meta.owner.endsWith(`:${personId}`) && now - meta.at <= SHARE_TTL_MS) {
    const files: File[] = [];
    let index = 0;
    for (const { name, type } of meta.files) {
      let body: Response | undefined;
      // Skipped (oversized) files leave gaps in the numbering.
      while (!(body = await cache.match(fileKey(index))) && index < MAX_FILES) index++;
      index++;
      if (body) files.push(new File([await body.blob()], name, { type }));
    }
    share = { text: meta.text, files };
  }
  await clearShare(store);
  return share;
}
