/// <reference lib="webworker" />
// The app-shell service worker (docs/UI.md > Responsive layout, PWA, tabs,
// icons: "an app-shell service worker that caches only shell and kit,
// never household data; an offline page"). `injectManifest`, not
// `generateSW` (vite.config.ts's own plugin call): `generateSW`'s
// `navigateFallback` option installs an implicit "serve this for every
// navigation" route ahead of anything a config adds, which a prior attempt
// at this exact rule found by inspecting the generated output - a custom
// `runtimeCaching` navigate rule never ran, because that implicit route
// always won first. Writing the fetch handler directly, the way this file
// does, is the only way to make navigation genuinely network-first.
//
// Three rules, learned from the legacy hub's own `sw.js` v5 (getmaipai/
// home lane 4 item 2, 2026-09-13):
// - Navigations are network-first: try the network, and only on failure
//   serve the precached offline page. The precached `index.html` a
//   `navigateFallback`-style route would serve instead can reference
//   hashed chunks that are no longer all cached, which renders a blank
//   page offline - a real regression the legacy hub hit and fixed by
//   moving off cache-first for the shell (its own CACHE_VERSION v2 note).
// - Firefox is passed through entirely (no fetch interception at all):
//   its Local Network Access gate auto-allows a page's own requests to a
//   LAN host but blocks the identical request when a service worker makes
//   it, so every SW-routed fetch died with a NetworkError and a healthy
//   hub looked unreachable (legacy's own v5 note, same root cause here -
//   this hub is reached by a LAN hostname too). getmaipai/home#90: this
//   used to gate only the navigate listener below - `precacheAndRoute()`
//   registers its OWN 'fetch' listener unconditionally (confirmed against
//   the installed workbox-precaching source: its `addRoute()` always adds
//   a handler), so Firefox was still getting precache interception for
//   every JS/CSS/font/icon request even though this comment claimed
//   otherwise. Skipped entirely on Firefox now, below.
// - WebKit also gets no fetch handler: interception breaks background media.
// - Everywhere else, the built JS/CSS/font/icon assets are precached and
//   served cache-first by `precacheAndRoute` below, unchanged from
//   workbox's own default - correct because Vite's filenames are content-
//   hashed (a cache hit is always the right bytes).
//
// getmaipai/home#90: every call that can register a 'fetch' listener -
// the navigate handler right below and `precacheAndRoute()` after it -
// lives inside the ONE `if (!PASSTHROUGH)` block below, not two separate
// gated call sites, so a future third registration (a background-sync
// listener, a runtime-caching route) either joins this block or is
// visibly, deliberately outside it - the exact "gated the first site,
// missed the second" shape that caused this bug can't quietly repeat.
// `cleanupOutdatedCaches()` stays OUTSIDE this block, unconditional: it
// only ever registers an 'activate' listener that deletes STALE
// `-precache-` caches, which matters most for a Firefox install that
// hit this exact bug before the fix shipped and is still carrying a
// real precache entry from when Firefox wrongly had one - gating it too
// would leave that leftover cache stuck forever with nothing left to
// delete it.
//
// Within the block: registered first, deliberately, before
// `precacheAndRoute` adds its own 'fetch' listener - a service worker
// with multiple 'fetch' listeners runs them in registration order, and
// only the first call to `respondWith()` on a given event wins. This
// listener claims navigations and returns without calling
// `respondWith()` for everything else, so workbox's own precache
// routing still handles every other request exactly as it would if
// this were its only listener. Zero 'fetch' listeners register at all
// when Firefox (matching "no fetch interception at all" two paragraphs
// up literally, not just in the callback's own behavior) - see
// `src/sw.test.ts`, which asserts that directly against the built
// worker module.
import { precacheAndRoute, cleanupOutdatedCaches, matchPrecache } from "workbox-precaching";
import { clearShare, stashShare } from "./lib/share/shareStash";

declare const self: ServiceWorkerGlobalScope;

const OFFLINE_URL = "/offline.html";
const UA = self.navigator?.userAgent ?? "";
const CHROMIUM = /\b(?:Chrome|Chromium|Edg)\//.test(UA) && !/iPhone|iPad|iPod/.test(UA);
const PASSTHROUGH = /\bFirefox\//.test(UA) || (/AppleWebKit\//.test(UA) && !CHROMIUM);

const OWNER_CACHE = "maipai-media-owner";
const OWNER_KEY = "/__media-owner";
const MEDIA_PREFIX = "maipai-media-v1:";
/** The page announces the signed-in person's bucket by message; it is stored so a restarted worker still knows. */
async function activeMediaBucket(): Promise<string | null> {
  const stored = await (await caches.open(OWNER_CACHE)).match(OWNER_KEY);
  const name = stored ? await stored.text() : "";
  return name.startsWith(MEDIA_PREFIX) ? name : null;
}

if (!PASSTHROUGH) {
  self.addEventListener("message", (event: ExtendableMessageEvent) => {
    const data = event.data as { type?: string; bucket?: string | null } | null;
    if (!CHROMIUM || data?.type !== "maipai-media-owner") return;
    event.waitUntil((async () => {
      const cache = await caches.open(OWNER_CACHE);
      if (typeof data.bucket === "string" && data.bucket.startsWith(MEDIA_PREFIX)) await cache.put(OWNER_KEY, new Response(data.bucket));
      else { await cache.delete(OWNER_KEY); await clearShare().catch(() => {}); }
    })());
  });
  self.addEventListener("fetch", (event: FetchEvent) => {
    const req = event.request;
    // The manifest's share target: keep what was shared for the signed-in person, then open a chat that takes it (ShareIntake).
    if (CHROMIUM && req.method === "POST" && new URL(req.url).pathname === "/share-target") {
      event.respondWith((async () => {
        const owner = await activeMediaBucket();
        const kept = await req.formData().then((form) => stashShare(form, owner)).catch(() => false);
        const path = !owner ? "/chat?shared=signed-out" : kept ? "/chat?shared=1" : "/chat";
        return new Response(null, { status: 303, headers: { Location: path } });
      })());
      return;
    }
    if (req.method !== "GET") return;
    const url = new URL(req.url);
    if (CHROMIUM && url.origin === self.location.origin && (url.pathname.startsWith("/api/media/offline/file/") || url.pathname.startsWith("/api/offline/file/")) && !url.searchParams.has("download")) {
      // Only explicitly kept full copies enter this bucket. A network miss is never saved automatically.
      // Slicing a full cached response supports media players' Range requests without caching 206 responses.
      // Only the bucket of the person the page last announced is read; no announcement (signed out, expired) means the network.
      event.respondWith(activeMediaBucket().then(async (name) => {
        if (!name) return fetch(req);
        const cache = await caches.open(name);
        const cached = await cache.match(req.url);
        if (!cached) return fetch(req);
        const range = req.headers.get("range");
        const ifRange = req.headers.get("if-range");
        if (!range || (ifRange && ifRange !== cached.headers.get("etag") && ifRange !== cached.headers.get("last-modified"))) return cached;
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match || (!match[1] && !match[2])) return cached;
        const blob = await cached.blob();
        const start = match[1] ? Number(match[1]) : Math.max(0, blob.size - Number(match[2]));
        const end = match[1] && match[2] ? Math.min(Number(match[2]), blob.size - 1) : blob.size - 1;
        const headers = new Headers(cached.headers);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= blob.size) {
          headers.set("Content-Range", `bytes */${blob.size}`);
          headers.delete("Content-Length");
          return new Response(null, { status: 416, headers });
        }
        headers.set("Content-Range", `bytes ${start}-${end}/${blob.size}`);
        headers.set("Content-Length", String(end - start + 1));
        return new Response(blob.slice(start, end + 1), { status: 206, headers });
      }));
      return;
    }
    if (req.mode !== "navigate") return;
    // `matchPrecache`, not a bare `caches.match(OFFLINE_URL)`: a precached
    // entry's real cache key carries a `?__WB_REVISION__=...` query param
    // workbox adds itself, so a plain string match against the clean URL
    // never finds it - found live (2026-09-13), killing the backend mid-
    // session and reloading: the fallback silently resolved to `undefined`
    // and `Response.error()` took its place, so a genuinely offline
    // navigation failed outright instead of showing the offline page.
    // `matchPrecache` resolves the real key the same way the precache
    // route itself does, so it can never drift from how entries are
    // actually stored.
    event.respondWith(fetch(req).catch(() => matchPrecache(OFFLINE_URL).then((res) => res ?? Response.error())));
  });

  // `self.__WB_MANIFEST` is injected at build time (vite-plugin-pwa's
  // `injectManifest` strategy) with every build output file this
  // config's own `globIgnores`/`maximumFileSizeToCacheInBytes` allow
  // through - deliberately excluding the onnxruntime-web WASM runtime
  // (a lazily loaded model dependency for wake-word detection, not part
  // of the shell): eagerly precaching tens of megabytes on first load
  // would itself violate "caches only shell and kit," just in the
  // direction of doing too much. The normal HTTP cache still serves it
  // once fetched.
  precacheAndRoute(self.__WB_MANIFEST);
}
cleanupOutdatedCaches();

const WAITING_URL = "/api/notifications/closed-push/waiting";
const SEEN_URL = "/api/notifications/closed-push/seen";
/** The longest the phone waits on the hub before showing today's fixed line. */
const WAITING_BOUND_MS = 4000;
/** One fixed sentence per kind; the hub sends the kind, never the words (rule 6a). */
const KIND_LINE: Record<string, string> = {
  question: "Needs your answer",
  approval: "Asks before it goes on",
  review: "Wants you to look at the changes",
  done: "Finished its work",
  failed: "Stopped with a problem",
};
interface WaitingItem { id: string; kind: string; title: string; url: string }

/** What is waiting for the signed-in person, or nothing on any failure: signed out, offline, slow, or an answer of the wrong shape. */
async function waitingItems(): Promise<WaitingItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WAITING_BOUND_MS);
  try {
    const res = await fetch(WAITING_URL, { method: "GET", credentials: "same-origin", cache: "no-store", signal: controller.signal });
    if (!res.ok) return [];
    const body = (await res.json()) as { items?: unknown };
    if (!Array.isArray(body.items)) return [];
    const items: WaitingItem[] = [];
    for (const raw of body.items.slice(0, 3)) {
      const item = raw as Partial<WaitingItem> | null;
      if (item && typeof item.id === "string" && item.id !== "" && typeof item.kind === "string" && Object.hasOwn(KIND_LINE, item.kind) && typeof item.title === "string" && item.title !== ""
        && typeof item.url === "string" && item.url.startsWith("/") && !item.url.startsWith("//")) items.push({ id: item.id, kind: item.kind, title: item.title.slice(0, 120), url: item.url });
    }
    return items;
  } catch { return []; } finally { clearTimeout(timer); }
}

/** A tap opens only a page of this origin. Anything else (another host, a backslash form, a script address) opens Activity. */
function safeTarget(raw: unknown): string {
  const origin = self.location.origin;
  try {
    const url = new URL(typeof raw === "string" ? raw : "/activity", origin);
    return url.origin === origin ? url.href : new URL("/activity", origin).href;
  } catch { return new URL("/activity", origin).href; }
}

self.addEventListener("notificationclick", (event: NotificationEvent) => {
  event.notification.close();
  const target = safeTarget((event.notification.data as { url?: unknown } | undefined)?.url);
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
    const existing = windows.find((client) => "focus" in client && client.url.startsWith(self.location.origin));
    if (existing && "navigate" in existing) return existing.navigate(target).then(() => (existing as WindowClient).focus());
    return self.clients.openWindow(target);
  }));
});

self.addEventListener("push", (event: PushEvent) => {
  // Home sends no payload. The phone asks the hub what is waiting and builds each line here; with no answer it shows the fixed line.
  event.waitUntil((async () => {
    // A dot on the app icon; the app sets the real count when it opens (useAppBadge).
    void (self.navigator as Navigator & { setAppBadge?: () => Promise<void> } | undefined)?.setAppBadge?.().catch(() => {});
    const items = await waitingItems();
    if (items.length === 0) {
      await self.registration.showNotification("MaiPai Home", { body: "Something is waiting for you.", data: { url: "/activity" }, tag: "maipai-closed-push" });
      return;
    }
    const shown: string[] = [];
    try {
      for (const item of items) {
        await self.registration.showNotification(item.title, { body: KIND_LINE[item.kind]!, data: { url: item.url }, tag: `maipai-closed-push:${item.kind}:${item.url}` });
        shown.push(item.id);
      }
    } finally {
      // Shown means seen: name exactly what was shown (even when a later one failed), so a swiped alert does not come back. A failure here is ignored.
      if (shown.length > 0) await fetch(SEEN_URL, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: shown }) }).catch(() => undefined);
    }
  })());
});

// A new worker never waits (getmaipai/home#128, PWA-SW-01): install
// is followed by `skipWaiting()` unconditionally, so the build that
// was just fetched is the one that activates on the next load even
// when no client posts SKIP_WAITING (an older shell, a tab that
// never sends it). A page in view is not reloaded when it takes over
// (pwaBoot.ts's header has why: that reload made every first load
// after a hub restart load twice); a tab left open reloads once while
// hidden. The `message` handshake below
// stays for the client that does post.
self.addEventListener("install", () => {
  self.skipWaiting();
});

// The standard `registerType: "autoUpdate"` handshake (vite.config.ts):
// the client's registration script posts this the moment a new worker
// is found waiting, so it activates immediately instead of waiting for
// every open tab to close.
self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
