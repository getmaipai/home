import { afterEach, describe, expect, mock, test } from "bun:test";
import { voicePackApi } from "@/lib/voicePackApi";

const oldFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = oldFetch; });

describe("voicePackApi (VOICES-05)", () => {
  test("list posts the signed index source and trust, install posts the pack's target path", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => { calls.push({ url: String(input), body: JSON.parse(String(init?.body)) }); return Response.json({ packs: [], version: "0.1.0", previousVersion: null, smokeOk: true, smokeMessage: "" }); }) as unknown as typeof fetch;
    const index = { source: { kind: "url" as const, baseUrl: "https://example.com/index" }, trust: { rootPublicKeysPem: ["k"] } };
    await voicePackApi.list(index);
    await voicePackApi.install({ id: "starter-voices", version: "0.1.0", targetPath: "voices/starter-voices/0.1.0", channel: "stable", installed: false }, index);
    expect(calls[0]).toEqual({ url: "/api/store/voice-packs", body: index });
    expect(calls[1]!.url).toBe("/api/store/installs/starter-voices");
    expect(calls[1]!.body).toEqual({ targetPath: "voices/starter-voices/0.1.0", ...index });
  });
});
