import { describe, expect, test } from "bun:test";

// getmaipai/home#90: sw.ts's own header comment claims Firefox gets "no
// fetch interception at all", but a code review found `precacheAndRoute()`
// registered its own 'fetch' listener unconditionally - only the navigate
// listener's registration was gated on `PASSTHROUGH`. Fixed by moving both
// under the one `if (!PASSTHROUGH)` block in sw.ts. Verified here against
// the REAL built module (not a reimplementation of its logic) rather than
// in an actual browser:
// Playwright's own Firefox build cannot start in this environment
// ("Could not find profile folder" in headless mode, on the one retry a
// standing rule now allows - see docs/dev/session-b.md for the record
// and the two-step check Jesse can run in his own Firefox instead).
//
// `self` is a plain worker global, not a DOM window - safe to fully
// replace on `globalThis` for the module's own lifetime, and every test
// below restores it. `sw.ts` runs its `self.addEventListener(...)` calls
// as top-level side effects on import, so each scenario needs a genuinely
// fresh module evaluation: a cache-busting query string on the import
// specifier (the same trick a browser or bundler would use) gives each
// call its own module instance instead of bun's normal per-specifier
// cache returning the first run's already-executed module.
function fakeServiceWorkerGlobal(userAgent: string) {
  const listenersByType = new Map<string, unknown[]>();
  const skipWaitingCalls = { count: 0 };
  const fakeSelf = {
    navigator: { userAgent },
    // Empty, not the real build's manifest: this test proves how many
    // listeners get registered, not what they precache - workbox's own
    // `addToCacheList()` accepts an empty array as a normal, valid case.
    __WB_MANIFEST: [] as unknown[],
    addEventListener(type: string, fn: unknown) {
      listenersByType.set(type, [...(listenersByType.get(type) ?? []), fn]);
    },
    skipWaiting() {
      skipWaitingCalls.count += 1;
    },
    clients: { claim: async () => undefined },
  };
  return { fakeSelf, listenersByType, skipWaitingCalls };
}

async function loadSwWithUserAgent(
  userAgent: string,
  cacheBuster: string,
): Promise<{ fakeSelf: ReturnType<typeof fakeServiceWorkerGlobal>["fakeSelf"]; listenersByType: Map<string, unknown[]>; skipWaitingCalls: { count: number } }> {
  const { fakeSelf, listenersByType, skipWaitingCalls } = fakeServiceWorkerGlobal(userAgent);
  const previousSelf = (globalThis as { self?: unknown }).self;
  (globalThis as { self?: unknown }).self = fakeSelf;
  try {
    await import(`./sw.ts?${cacheBuster}`);
  } finally {
    (globalThis as { self?: unknown }).self = previousSelf;
  }
  return { fakeSelf, listenersByType, skipWaitingCalls };
}

describe("sw.ts (getmaipai/home#90): Firefox gets zero 'fetch' listeners, not one that always declines", () => {
  // One test, not two, and Firefox always runs first: workbox-precaching/
  // workbox-routing keep their OWN module-level singletons (the shared
  // router `precacheAndRoute()` registers its route on) across both
  // `import("./sw.ts?...")` calls below, since only the `sw.ts` specifier
  // itself is cache-busted, not its imports - a code review, 2026-09-13,
  // pointed out that two separate `test()` blocks make that ordering an
  // accident of declaration order rather than something this file
  // guarantees, so a reordering or an added third scenario could silently
  // change what the "Chromium" case actually measures. Firefox's own run
  // never touches that router at all (its whole `if (!PASSTHROUGH)` block
  // is skipped), so running it first and asserting zero is safe regardless;
  // Chromium's count is asserted as "at least one" rather than a specific
  // number for the same reason - the exact composition of workbox's
  // internal registrations isn't this file's contract to pin down, only
  // that some real interception is still happening for non-Firefox.
  test("Firefox: zero; Chromium: some (real interception still happens elsewhere)", async () => {
    const firefoxListeners = await loadSwWithUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:130.0) Gecko/20100101 Firefox/130.0",
      "ua=firefox",
    );
    expect(firefoxListeners.listenersByType.get("fetch") ?? []).toHaveLength(0);

    for (const [name, ua] of [
      ["safari", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15"],
      ["ios", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"],
      ["crios", "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 CriOS/128.0.0.0 Mobile Safari/604.1"],
    ] as const) {
      const webkit = await loadSwWithUserAgent(ua, `ua=${name}`);
      expect(webkit.listenersByType.get("fetch") ?? []).toHaveLength(0);
    }

    const chromiumListeners = await loadSwWithUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
      "ua=chromium",
    );
    expect((chromiumListeners.listenersByType.get("fetch") ?? []).length).toBeGreaterThan(0);
  });

  test("Chromium offline file requests use the explicit bucket, honour Range, and download bypasses the cache", async () => {
    const { fakeSelf, listenersByType } = await loadSwWithUserAgent("Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36", "cached-file");
    Object.assign(fakeSelf, { location: { origin: "https://example.com" } });
    const previousSelf = (globalThis as { self?: unknown }).self;
    const previousCaches = globalThis.caches;
    const previousFetch = globalThis.fetch;
    (globalThis as { self?: unknown }).self = fakeSelf;
    let network = 0;
    const stores = new Map<string, Map<string, Response>>();
    const store = (name: string) => stores.get(name) ?? stores.set(name, new Map()).get(name)!;
    Object.assign(globalThis, { caches: { open: async (name: string) => ({
      match: async (key: string) => store(name).get(key)?.clone(),
      put: async (key: string, value: Response) => { store(name).set(key, value); },
      delete: async (key: string) => store(name).delete(key),
    }) }, fetch: async () => { network++; return new Response("network"); } });
    const url = "https://example.com/api/media/offline/file/media/media-nova00";
    store("maipai-media-v1:person-atlas").set(url, new Response("0123456789", { headers: { ETag: '\"fp\"', "Content-Length": "10" } }));
    try {
      const listener = listenersByType.get("fetch")![0] as (event: unknown) => void;
      const call = async (url: string, headers: Record<string, string> = {}) => {
        let response: Promise<Response> | undefined;
        listener({ request: new Request(url, { headers }), respondWith: (value: Promise<Response>) => { response = value; } });
        return response ? await response : null;
      };
      const announce = async (bucket: string | null) => {
        const pending: Promise<unknown>[] = [];
        for (const handler of listenersByType.get("message") ?? []) (handler as (event: unknown) => void)({ data: { type: "maipai-media-owner", bucket }, waitUntil: (p: Promise<unknown>) => pending.push(p) });
        await Promise.all(pending);
      };
      // Nobody announced: the worker never reads a bucket, so another person on this browser gets the network, not a stranger's copy.
      expect(await (await call(url))!.text()).toBe("network");
      await announce("maipai-media-v1:person-pippa");
      expect(await (await call(url))!.text()).toBe("network");
      await announce("not-a-media-bucket");
      expect(await (await call(url))!.text()).toBe("network");
      network = 0;
      await announce("maipai-media-v1:person-atlas");
      expect(await (await call(url))!.text()).toBe("0123456789");
      // The generic route reads the very same active person bucket with the network unavailable.
      const genericUrl = "https://example.com/api/offline/file/media/media-nova00";
      store("maipai-media-v1:person-atlas").set(genericUrl, new Response("kept", { headers: { ETag: '"fp"', "Content-Length": "4" } }));
      const networkFetch = globalThis.fetch;
      globalThis.fetch = (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch;
      expect(await (await call(genericUrl))!.text()).toBe("kept");
      expect(await call(genericUrl + "?download=1")).toBeNull();
      globalThis.fetch = networkFetch;
      const partial = await call(url, { Range: "bytes=2-4", "If-Range": '\"fp\"' });
      expect(partial!.status).toBe(206); expect(await partial!.text()).toBe("234");
      expect((await call(url, { Range: "bytes=2-4", "If-Range": '\"old\"' }))!.status).toBe(200);
      expect((await call(url, { Range: "bytes=99-100" }))!.status).toBe(416);
      expect(await call(url + "?download=1")).toBeNull();
      expect(await call("https://example.com/api/media/items")).toBeNull();
      expect(await call("https://other.example.com/api/media/offline/file/media/media-nova00")).toBeNull();
      expect(network).toBe(0);
      await announce(null); // signed out or session expired: locked again
      expect(await (await call(url))!.text()).toBe("network");
    } finally {
      (globalThis as { self?: unknown }).self = previousSelf;
      Object.assign(globalThis, { fetch: previousFetch });
      if (previousCaches) Object.assign(globalThis, { caches: previousCaches }); else Reflect.deleteProperty(globalThis, "caches");
    }
  });

  test("a new worker skips waiting on install (home#128)", async () => {
    const { fakeSelf, listenersByType, skipWaitingCalls } = await loadSwWithUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
      "ua=chromium-install",
    );
    const installListeners = listenersByType.get("install") ?? [];
    expect(installListeners).toHaveLength(1);
    expect(skipWaitingCalls.count).toBe(0);
    const previousSelf = (globalThis as { self?: unknown }).self;
    (globalThis as { self?: unknown }).self = fakeSelf;
    try {
      (installListeners[0] as (event: unknown) => void)({});
    } finally {
      (globalThis as { self?: unknown }).self = previousSelf;
    }
    expect(skipWaitingCalls.count).toBe(1);
  });

  test("notification click opens or focuses the Activity page when the notification names no page", async () => {
    const { fakeSelf, listenersByType } = await loadSwWithUserAgent(
      "Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36",
      "notification-click",
    );
    Object.assign(fakeSelf, { location: { origin: "http://localhost:8787" } });
    const focused: string[] = [];
    Object.assign(fakeSelf.clients, {
      matchAll: async () => [{ url: "http://localhost:8787/chat", navigate: async (url: string) => { focused.push(url); }, focus: async () => { focused.push("focused"); } }],
      openWindow: async (url: string) => { focused.push(url); },
    });
    const previousSelf = (globalThis as { self?: unknown }).self;
    (globalThis as { self?: unknown }).self = fakeSelf;
    try {
      let waited: Promise<unknown> | undefined;
      let closed = false;
      const listener = (listenersByType.get("notificationclick") ?? [])[0] as (event: unknown) => void;
      listener({ notification: { close: () => { closed = true; }, data: undefined }, waitUntil: (promise: Promise<unknown>) => { waited = promise; } });
      await waited;
      expect(closed).toBe(true);
      expect(focused).toEqual(["http://localhost:8787/activity", "focused"]);
    } finally {
      (globalThis as { self?: unknown }).self = previousSelf;
    }
  });

  test("notification click opens or focuses the page named in the notification data", async () => {
    const { fakeSelf, listenersByType } = await loadSwWithUserAgent(
      "Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36",
      "notification-click-data",
    );
    Object.assign(fakeSelf, { location: { origin: "http://localhost:8787" } });
    const focused: string[] = [];
    Object.assign(fakeSelf.clients, {
      matchAll: async () => [{ url: "http://localhost:8787/chat", navigate: async (url: string) => { focused.push(url); }, focus: async () => { focused.push("focused"); } }],
      openWindow: async (url: string) => { focused.push(url); },
    });
    const previousSelf = (globalThis as { self?: unknown }).self;
    (globalThis as { self?: unknown }).self = fakeSelf;
    try {
      let waited: Promise<unknown> | undefined;
      let closed = false;
      const listener = (listenersByType.get("notificationclick") ?? [])[0] as (event: unknown) => void;
      listener({ notification: { close: () => { closed = true; }, data: { url: "/chat/abc" } }, waitUntil: (promise: Promise<unknown>) => { waited = promise; } });
      await waited;
      expect(closed).toBe(true);
      expect(focused).toEqual(["http://localhost:8787/chat/abc", "focused"]);
    } finally {
      (globalThis as { self?: unknown }).self = previousSelf;
    }
  });

  // CODE-NOTIFY-02: the push is still empty. The worker asks the hub what is waiting (signed in by the session cookie, bounded to 4 seconds)
  // and shows one notification per item; any failure shows today's fixed line and Activity.
  async function pushWith(cacheBuster: string, answer: (url: string, init: RequestInit | undefined) => Promise<Response>, hurryTimeout = false, failShowAt = -1) {
    const { fakeSelf, listenersByType } = await loadSwWithUserAgent("Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36", cacheBuster);
    const shown: { title: string; options: NotificationOptions }[] = [];
    const calls: { url: string; method: string; body?: string }[] = [];
    Object.assign(fakeSelf, { location: { origin: "http://localhost:8787" }, registration: { showNotification: async (title: string, options: NotificationOptions) => { if (shown.length === failShowAt) throw new Error("shown refused"); shown.push({ title, options }); } } });
    const previous = { self: (globalThis as { self?: unknown }).self, fetch: globalThis.fetch, setTimeout: globalThis.setTimeout };
    (globalThis as { self?: unknown }).self = fakeSelf;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), method: init?.method ?? "GET", ...(typeof init?.body === "string" ? { body: init.body } : {}) }); return String(url).endsWith("/closed-push/seen") ? new Response(null, { status: 204 }) : answer(String(url), init); }) as typeof fetch;
    if (hurryTimeout) globalThis.setTimeout = ((fn: () => void, ms?: number) => previous.setTimeout(fn, ms === 4000 ? 0 : ms)) as typeof setTimeout;
    try {
      let waited: Promise<unknown> | undefined;
      const listener = (listenersByType.get("push") ?? [])[0] as (event: unknown) => void;
      listener({ waitUntil: (promise: Promise<unknown>) => { waited = promise; } });
      await (waited as Promise<unknown> | undefined)?.catch(() => undefined);
    } finally {
      (globalThis as { self?: unknown }).self = previous.self; globalThis.fetch = previous.fetch; globalThis.setTimeout = previous.setTimeout;
    }
    return { shown, calls, fakeSelf, listenersByType };
  }
  const FALLBACK = { title: "MaiPai Home", body: "Something is waiting for you.", url: "/activity" };
  const expectFallback = (shown: { title: string; options: NotificationOptions }[]) => {
    expect(shown).toHaveLength(1);
    expect(shown[0]!.title).toBe(FALLBACK.title);
    expect(shown[0]!.options.body).toBe(FALLBACK.body);
    expect((shown[0]!.options.data as { url: string }).url).toBe(FALLBACK.url);
  };

  test("push asks closed-push/waiting and shows one notification per item with its fixed line and chat address", async () => {
    const items = [
      { id: "notif-1", kind: "question", title: "A coding session", url: "/chat?conversation=conv-1" },
      { id: "notif-2", kind: "approval", title: "Private plan", url: "/chat?conversation=conv-2" },
      { id: "notif-3", kind: "review", title: "A coding session", url: "/chat?conversation=conv-3" },
    ];
    const { shown, calls } = await pushWith("push-items", async () => new Response(JSON.stringify({ items }), { status: 200, headers: { "content-type": "application/json" } }));
    expect(calls[0]).toEqual({ url: "/api/notifications/closed-push/waiting", method: "GET" });
    // Shown means seen: the worker names exactly the ids it showed, right after showing them, so a swiped alert does not come back.
    expect(calls[1]).toEqual({ url: "/api/notifications/closed-push/seen", method: "POST", body: JSON.stringify({ ids: ["notif-1", "notif-2", "notif-3"] }) });
    expect(shown.map((n) => [n.title, n.options.body])).toEqual([
      ["A coding session", "Needs your answer"], ["Private plan", "Asks before it goes on"], ["A coding session", "Wants you to look at the changes"],
    ]);
    expect(shown.map((n) => (n.options.data as { url: string }).url)).toEqual(items.map((i) => i.url));
    expect(new Set(shown.map((n) => n.options.tag)).size).toBe(3);
  });

  test("when showing one item throws midway, the ids actually shown are still posted as seen", async () => {
    const items = [1, 2, 3].map((n) => ({ id: `notif-${n}`, kind: "question", title: "A coding session", url: `/chat?conversation=conv-${n}` }));
    const { shown, calls } = await pushWith("push-partial", async () => new Response(JSON.stringify({ items }), { status: 200 }), false, 2);
    expect(shown).toHaveLength(2);
    expect(calls.find((c) => c.url.endsWith("/seen"))?.body).toBe(JSON.stringify({ ids: ["notif-1", "notif-2"] }));
  });

  test("done and failed items use their own fixed lines", async () => {
    const { shown } = await pushWith("push-done", async () => new Response(JSON.stringify({ items: [{ id: "notif-4", kind: "done", title: "A coding session", url: "/chat?conversation=c" }, { id: "notif-5", kind: "failed", title: "A coding session", url: "/chat?conversation=d" }] }), { status: 200 }));
    expect(shown.map((n) => n.options.body)).toEqual(["Finished its work", "Stopped with a problem"]);
  });

  test("an empty answer, a sign-out, a server error, a network failure and a bad shape all show today's fixed line and Activity", async () => {
    const cases: [string, () => Promise<Response>][] = [
      ["empty", async () => new Response(JSON.stringify({ items: [] }), { status: 200 })],
      ["signed-out", async () => new Response("{}", { status: 401 })],
      ["error", async () => new Response("no", { status: 500 })],
      ["network", async () => { throw new TypeError("offline"); }],
      ["shape", async () => new Response(JSON.stringify({ items: [{ id: "x", kind: "nonsense", title: 5, url: "https://evil.example/" }] }), { status: 200 })],
      ["not-json", async () => new Response("<html>", { status: 200 })],
    ];
    for (const [name, answer] of cases) { const run = await pushWith(`push-fallback-${name}`, answer); expectFallback(run.shown); expect(run.calls.filter((c) => c.method === "POST"), name).toEqual([]); }
  });

  test("an answer that never comes within the time bound shows the fixed line", async () => {
    const { shown } = await pushWith("push-timeout", (_url, init) => new Promise<Response>((_resolve, reject) => { init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))); }), true);
    expectFallback(shown);
  });

  test("a tap opens the item's own-origin address; any other origin, scheme or backslash trick opens Activity", async () => {
    const { fakeSelf, listenersByType } = await loadSwWithUserAgent("Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36", "push-tap");
    Object.assign(fakeSelf, { location: { origin: "http://localhost:8787" } });
    const opened: string[] = [];
    Object.assign(fakeSelf.clients, { matchAll: async () => [], openWindow: async (url: string) => { opened.push(url); } });
    const previous = (globalThis as { self?: unknown }).self;
    (globalThis as { self?: unknown }).self = fakeSelf;
    try {
      const click = async (data: unknown) => { let waited: Promise<unknown> | undefined; ((listenersByType.get("notificationclick") ?? [])[0] as (event: unknown) => void)({ notification: { close: () => {}, data }, waitUntil: (p: Promise<unknown>) => { waited = p; } }); await waited; };
      await click({ url: "/chat?conversation=conv-1" });
      await click({ url: "/activity" });
      await click({ url: "//example.com/x" });
      await click({ url: "/\\example.com/x" });
      await click({ url: "https://example.com/x" });
      await click({ url: "javascript:alert(1)" });
      await click({ url: "http://localhost:8787/chat?conversation=conv-2" });
      await click(undefined);
      expect(opened).toEqual([
        "http://localhost:8787/chat?conversation=conv-1", "http://localhost:8787/activity", "http://localhost:8787/activity", "http://localhost:8787/activity",
        "http://localhost:8787/activity", "http://localhost:8787/activity", "http://localhost:8787/chat?conversation=conv-2", "http://localhost:8787/activity",
      ]);
    } finally {
      (globalThis as { self?: unknown }).self = previous;
    }
  });
});
