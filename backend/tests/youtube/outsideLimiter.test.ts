// RULES V2: only the Stack's household limiter may reach YouTube. Home's generic fetchers (search page reads, favicons,
// news pictures, package host.fetch) must refuse a live video host, on the first address and on every redirect.
import { afterEach, describe, expect, test } from "bun:test";
import { fetchTryingEachAddress } from "@/lib/addressFallback";
import { __setPackageFetchForTests, performHttpFetch } from "@/lib/packageHost";

const lookupAll = async () => [{ address: "93.184.216.34", family: 4 }];
afterEach(() => __setPackageFetchForTests(null));

describe("Home's own fetchers never reach a live video host", () => {
  test.each(["https://www.youtube.com/watch?v=abcdefghijk", "https://i.ytimg.com/vi/x/hq.jpg", "https://youtube.com./favicon.ico", "https://youtu.be/abc"])("%s is refused before any request", async (url) => {
    const asked: string[] = [];
    await expect(fetchTryingEachAddress(url, {}, { lookupAll, request: async (target) => { asked.push(target.hostname); return new Response("ok"); } })).rejects.toThrow();
    expect(asked).toEqual([]);
  });

  test("a redirect onto YouTube is not followed", async () => {
    const asked: string[] = [];
    const request = async (target: URL) => { asked.push(target.hostname); return new Response(null, { status: 302, headers: { location: "https://www.youtube.com/watch?v=abcdefghijk" } }); };
    await expect(fetchTryingEachAddress("https://example.com/go", { redirect: "follow" }, { lookupAll, request })).rejects.toThrow();
    expect(asked).toEqual(["example.com"]);
  });

  test("package host.fetch refuses the address and the redirect", async () => {
    const asked: string[] = [];
    __setPackageFetchForTests(async (input) => { asked.push(new URL(String(input)).hostname); return new Response(null, { status: 302, headers: { location: "https://www.youtube.com/" } }); });
    await expect(performHttpFetch("https://www.youtube.com/watch?v=abcdefghijk")).rejects.toThrow();
    expect(asked).toEqual([]);
  });
});
