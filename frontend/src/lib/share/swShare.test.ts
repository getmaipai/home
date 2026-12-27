import { describe, expect, test } from "bun:test";
import { fakeCaches } from "@/lib/share/shareStash.test";
import { takeShare } from "@/lib/share/shareStash";

describe("the service worker takes a share-sheet POST", () => {
  test("stashes it for the announced person and redirects to a new chat", async () => {
    const listeners: Array<[string, (event: unknown) => void]> = [];
    const store = fakeCaches();
    await (await store.open("maipai-media-owner")).put("/__media-owner", new Response("maipai-media-v1:p1"));
    const saved = { self: (globalThis as Record<string, unknown>).self, caches: (globalThis as Record<string, unknown>).caches };
    const self = { navigator: { userAgent: "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36" }, __WB_MANIFEST: [], location: { origin: "http://hub.test" }, addEventListener: (type: string, fn: (event: unknown) => void) => listeners.push([type, fn]), skipWaiting() {}, clients: { claim: async () => undefined }, registration: {} };
    Object.assign(globalThis, { self, caches: store });
    try {
      const fresh = "share";
      await import(`../../sw.ts?${fresh}`);
      const form = new FormData();
      form.set("text", "hi");
      let answer: Promise<Response> | undefined;
      const request = { method: "POST", url: "http://hub.test/share-target", formData: async () => form };
      // The worker's own handler is registered first; a shared workbox router may follow it.
      for (const [type, fn] of listeners.filter(([t]) => t === "fetch").slice(0, 1)) if (type) fn({ request, respondWith: (r: Promise<Response>) => { answer ??= r; } });
      const response = await answer!;
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("/chat?shared=1");
      expect((await takeShare("p1", store))?.text).toBe("hi");
    } finally {
      Object.assign(globalThis, saved);
    }
  });
});
