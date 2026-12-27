import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { clearShare, stashShare, takeShare, SHARE_TTL_MS } from "@/lib/share/shareStash";

export function fakeCaches(): CacheStorage {
  const stores = new Map<string, Map<string, Response>>();
  const open = async (name: string) => {
    const map = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, map);
    const key = (k: unknown) => new URL(String((k as Request).url ?? k), "http://x").pathname;
    return {
      put: async (k: string, v: Response) => { map.set(key(k), v); },
      match: async (k: string) => map.get(key(k))?.clone(),
    } as unknown as Cache;
  };
  return { open, delete: async (name: string) => stores.delete(name) } as unknown as CacheStorage;
}

function shareForm(): FormData {
  const form = new FormData();
  form.set("title", "A page");
  form.set("text", "Look at this");
  form.set("url", "https://example.com/a");
  form.append("files", new File(["hello"], "note.txt", { type: "text/plain" }));
  return form;
}

describe("share stash", () => {
  test("hands text, link and files to the person who was signed in, once", async () => {
    const store = fakeCaches();
    expect(await stashShare(shareForm(), "maipai-media-v1:p1", store)).toBe(true);
    const share = await takeShare("p1", store);
    expect(share?.text).toBe("A page\nLook at this\nhttps://example.com/a");
    expect(share?.files.map((f) => [f.name, f.type])).toEqual([["note.txt", "text/plain"]]);
    expect(await share!.files[0]!.text()).toBe("hello");
    expect(await takeShare("p1", store)).toBeNull();
  });
  test("keeps nothing when nobody is signed in", async () => {
    const store = fakeCaches();
    expect(await stashShare(shareForm(), null, store)).toBe(false);
    expect(await takeShare("p1", store)).toBeNull();
  });
  test("never hands one person's share to another, and drops it", async () => {
    const store = fakeCaches();
    await stashShare(shareForm(), "maipai-media-v1:p1", store);
    expect(await takeShare("p2", store)).toBeNull();
    expect(await takeShare("p1", store)).toBeNull();
  });
  test("expires, and sign-out clears it", async () => {
    const store = fakeCaches();
    await stashShare(shareForm(), "maipai-media-v1:p1", store, 1_000);
    expect(await takeShare("p1", store, 1_000 + SHARE_TTL_MS + 1)).toBeNull();
    await stashShare(shareForm(), "maipai-media-v1:p1", store);
    await clearShare(store);
    expect(await takeShare("p1", store)).toBeNull();
  });
  test("the manifest registers the app as a share target for text, links and files", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../../public/manifest.webmanifest", import.meta.url), "utf8"));
    expect(manifest.share_target).toMatchObject({ action: "/share-target", method: "POST", enctype: "multipart/form-data", params: { title: "title", text: "text", url: "url" } });
    expect(manifest.share_target.params.files[0].name).toBe("files");
    expect(manifest.share_target.params.files[0].accept).toContain("image/*");
  });
});
