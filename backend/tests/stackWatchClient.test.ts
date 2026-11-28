// AD-SKIP-WATCH-01: the typed Stack client's watch methods against a scripted fetch, plus the event-feed parsing they share.
import { describe, expect, test } from "bun:test";
import { createStackClient } from "@/lib/stack/client";
import { StackError } from "@/lib/stack/errors";
import { parseSseChunk, watchEventFrom, type StackWatchEvent } from "@/lib/stack/watch";

const WATCH = { id: "w1", feedUrl: "https://pod.example.com/feed.xml", intervalMin: 60, enabled: true, state: "idle", lastCheckedAt: null, nextCheckAt: null, failCount: 0, lastError: null };
type Seen = { method: string; path: string; body: unknown };

function clientWith(handler: (seen: Seen) => Response) {
  const seen: Seen[] = [];
  const fetcher = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    const entry = { method: init?.method ?? "GET", path: url.pathname + url.search, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined };
    seen.push(entry);
    return handler(entry);
  }) as typeof fetch;
  return { client: createStackClient({ baseUrl: "http://127.0.0.1:9", fetch: fetcher }), seen };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("watch client", () => {
  test("registerWatch posts the feed address, interval and backfill and parses the watch", async () => {
    const { client, seen } = clientWith(() => json({ watch: WATCH }));
    const watch = await client.registerWatch!({ feedUrl: WATCH.feedUrl, intervalMin: 60, backfill: 3 });
    expect(watch.id).toBe("w1");
    expect(seen[0]).toEqual({ method: "POST", path: "/stack/v1/watches", body: { feedUrl: WATCH.feedUrl, intervalMin: 60, backfill: 3 } });
  });
  test("watchStatus reads by feed address, and a 404 means there is no watch", async () => {
    const { client, seen } = clientWith((entry) => entry.path.includes("missing") ? json({ error: "No watch for that feed." }, 404) : json({ watch: WATCH, episodes: [{ guid: "a", state: "ready", percent: 100, fileSha256: "f".repeat(64) }] }));
    const status = await client.watchStatus!(WATCH.feedUrl);
    expect(status?.episodes[0]).toMatchObject({ guid: "a", state: "ready" });
    expect(seen[0]!.path).toBe(`/stack/v1/watches/status?feedUrl=${encodeURIComponent(WATCH.feedUrl)}`);
    expect(await client.watchStatus!("https://missing.example/feed")).toBeNull();
  });
  test("a changed shape from the Stack fails loudly instead of showing a blank row", async () => {
    const { client } = clientWith(() => json({ watch: WATCH, episodes: [{ guid: "a", state: "exploded" }] }));
    await expect(client.watchStatus!(WATCH.feedUrl)).rejects.toThrow();
  });
  test("deleteWatch treats a watch that is already gone as done, and reports other failures", async () => {
    const gone = clientWith(() => json({ error: "No such watch." }, 404));
    await gone.client.deleteWatch!("w1");
    expect(gone.seen[0]).toMatchObject({ method: "DELETE", path: "/stack/v1/watches/w1" });
    const broken = clientWith(() => json({ error: "boom" }, 500));
    await expect(broken.client.deleteWatch!("w1")).rejects.toBeInstanceOf(StackError);
  });
  test("check and retry post to the watch's own routes", async () => {
    const { client, seen } = clientWith(() => json({ ok: true }, 202));
    await client.checkWatch!("w1");
    await client.retryWatchEpisode!("w1", "guid/1");
    expect(seen).toEqual([{ method: "POST", path: "/stack/v1/watches/w1/check", body: undefined }, { method: "POST", path: "/stack/v1/watches/w1/episodes/retry", body: { guid: "guid/1" } }]);
  });
  test("the stored copy comes back as a stream, and a segment record that is not there is null", async () => {
    const { client, seen } = clientWith((entry) => entry.path.endsWith("/source") ? new Response("bytes", { status: 200 }) : json({ error: "No segment record for that file." }, 404));
    expect(await (await client.fetchSegmentSource!("a".repeat(64))).text()).toBe("bytes");
    expect(seen[0]!.path).toBe(`/stack/v1/segments/${"a".repeat(64)}/source`);
    expect(await client.segmentRecord!("b".repeat(64))).toBeNull();
  });
  test("the event feed hands over watch frames only, across chunks that split a frame", async () => {
    const frames = [
      `: keepalive\n\nid: 1\nevent: watch.episode\ndata: {"id":"watch.episode","seq":1,"data":{"watchId":"w1","feedUrl":"${WATCH.feedUrl}","guid":"a","state":"downloading","percent":40}}\n\n`,
      `id: 2\nevent: job.progress\ndata: {"id":"job.progress","seq":2,"data":{}}\n\nid: 3\nevent: watch.checked\ndata: {"id":"watch.checked","seq":3,`,
      `"data":{"watchId":"w1","feedUrl":"${WATCH.feedUrl}","newEpisodes":2}}\n\n`,
    ];
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({ start(controller) { for (const frame of frames) controller.enqueue(encoder.encode(frame)); controller.close(); } });
    const { client } = clientWith(() => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }));
    const got: StackWatchEvent[] = [];
    await client.watchEvents!((event) => got.push(event), { signal: new AbortController().signal });
    expect(got.map((event) => event.type)).toEqual(["watch.episode", "watch.checked"]);
    expect(got[1]!.data).toMatchObject({ newEpisodes: 2 });
  });
  test("frames that are not ours or not JSON are ignored", () => {
    expect(watchEventFrom({ event: "job.done", data: "{}" })).toBeNull();
    expect(watchEventFrom({ event: "watch.episode", data: "not json" })).toBeNull();
    expect(parseSseChunk("event: a\ndata: 1\n\nevent: b\ndata: 2")).toEqual({ frames: [{ event: "a", data: "1" }], rest: "event: b\ndata: 2" });
  });
});
