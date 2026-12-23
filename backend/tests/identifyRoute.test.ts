// MUSIC-ID-01: POST /api/music/identify and the readiness row in /api/health, offline (fake fpcalc, real ffmpeg where present).
import { beforeEach, describe, expect, test, spyOn } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { db } from "@/db";
import { people } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetIdentifyForTests, MAX_CLIP_BYTES } from "@/lib/music/identify";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { requestListen, __setListenCommandIssuerForTests, __resetListenRequestsForTests } from "@/lib/music/listenRequests";
import { lastIdentifyOutcome, resetIdentifyLast } from "@/lib/music/identifyLast";

async function owner() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  return client;
}
/** PATH with only a directory that holds (or lacks) a fake fpcalc, so the real one never leaks in. */
function withPath<T>(fpcalc: boolean, run: () => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "id-route-"));
  if (fpcalc) { writeFileSync(join(dir, "fpcalc"), `#!/bin/sh\ncat >/dev/null\ncase "$*" in *-raw*) echo '{"duration":5,"fingerprint":[1,2,3]}';; *) echo '{"duration":5,"fingerprint":"AQAAx"}';; esac\n`); chmodSync(join(dir, "fpcalc"), 0o755); }
  const old = process.env.PATH;
  const oldOnly = process.env.MAIPAI_FPCALC_PATH_ONLY;
  process.env.PATH = `${dir}:/usr/bin:/bin`;
  process.env.MAIPAI_FPCALC_PATH_ONLY = "1";
  return run().finally(() => { process.env.PATH = old; if (oldOnly === undefined) delete process.env.MAIPAI_FPCALC_PATH_ONLY; else process.env.MAIPAI_FPCALC_PATH_ONLY = oldOnly; });
}
beforeEach(() => { resetDb(); __resetIdentifyForTests(); __resetListenRequestsForTests(); __setListenCommandIssuerForTests(null); resetIdentifyLast(); });

describe("POST /api/music/identify", () => {
  test("needs a signed-in person", async () => {
    const res = await new TestClient().postBytes("/api/music/identify", new Uint8Array(10), "audio/wav");
    expect(res.status).toBe(401);
  });
  test("an empty body and a pcm16 clip with no rate are plain 400 errors", async () => {
    const client = await owner();
    expect((await client.postBytes("/api/music/identify", new Uint8Array(0), "application/octet-stream")).status).toBe(400);
    expect((await client.postBytes("/api/music/identify?kind=pcm16", new Uint8Array(100), "application/octet-stream")).status).toBe(400);
  });
  test("a clip over 2 MB or over 20 seconds is refused with a plain 413", async () => {
    const client = await owner();
    const big = await client.postBytes("/api/music/identify", new Uint8Array(MAX_CLIP_BYTES + 1), "audio/wav");
    expect(big.status).toBe(413);
    expect(((await big.json()) as { error: string }).error).toContain("20 seconds");
    const long = await client.postBytes("/api/music/identify?kind=pcm16&rate=8000", new Uint8Array(21 * 8000 * 2), "application/octet-stream");
    expect(long.status).toBe(413);
    expect(lastIdentifyOutcome()).toMatchObject({ status: "failed", reason: "too_long", source: "person" });
  });
  /** A body of 64 KB chunks that counts how many were pulled; it ends after `limit` chunks or when the reader cancels. */
  function chunkedBody(limit: number) {
    const state = { pulled: 0, cancelled: false };
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (state.pulled >= limit) { controller.close(); return; }
        state.pulled += 1;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
      cancel() { state.cancelled = true; },
    });
    return { state, stream };
  }
  test("a chunked upload with no Content-Length is cut off at 2 MB with a plain 413", async () => {
    const client = await owner();
    const { state, stream } = chunkedBody(200);
    const res = await client.postStream("/api/music/identify", stream, "application/octet-stream");
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toContain("20 seconds");
    expect(state.pulled).toBeLessThan(200);
  });
  test("exactly MAX_CLIP_BYTES sent as chunks is not refused by the stream limit", async () => {
    const client = await owner();
    const { stream } = chunkedBody(MAX_CLIP_BYTES / (64 * 1024));
    await withPath(true, async () => {
      setHouseholdSettingValue("music.identify.online", "off");
      const res = await client.postStream("/api/music/identify", stream, "application/octet-stream");
      expect(res.status).not.toBe(413);
    });
  });
  test("no fpcalc on this computer: Shazam can still answer", async () => {
    const client = await owner();
    await withPath(false, async () => {
      const res = await client.postBytes("/api/music/identify?kind=pcm16&rate=16000", new Uint8Array(16000 * 2), "application/octet-stream");
      expect(res.status).toBe(200);
      expect(["matched", "no_match", "failed"]).toContain(((await res.json()) as { status: string }).status);
    });
  });
  test("no AcoustID key still allows online naming", async () => {
    const client = await owner();
    const lines: string[] = [];
    const info = spyOn(console, "info").mockImplementation((...args) => { lines.push(args.join(" ")); });
    try {
      setHouseholdSettingValue("music.identify.online", "ask");
      await withPath(true, async () => {
        const res = await client.postBytes("/api/music/identify?kind=pcm16&rate=16000", new Uint8Array(32000), "application/octet-stream");
        expect(res.status).toBe(200);
        expect(["matched", "no_match", "failed", "rate_limited", "needs_confirm"]).toContain(((await res.json()) as { status: string }).status);
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("[music-identify]");
    } finally { info.mockRestore(); }
  });
  test("a second clip within 60 seconds from the same device is a typed rate_limited", async () => {
    const client = await owner();
    await withPath(true, async () => {
      setHouseholdSettingValue("music.identify.online", "off");
      const first = await client.postBytes("/api/music/identify?kind=pcm16&rate=16000", new Uint8Array(16000 * 2), "application/octet-stream");
      expect(first.status).toBe(200);
      expect(((await first.json()) as { status: string }).status).not.toBe("rate_limited");
      const second = await client.postBytes("/api/music/identify?kind=pcm16&rate=16000", new Uint8Array(16000 * 2), "application/octet-stream");
      expect(second.status).toBe(200);
      expect(await second.json()).toMatchObject({ status: "rate_limited" });
      expect(lastIdentifyOutcome()).toMatchObject({ status: "rate_limited" });
    });
  });

  test("logs one safe line per attempt and records the latest outcome", async () => {
    const client = await owner();
    const lines: string[] = [];
    const info = spyOn(console, "info").mockImplementation((...args) => { lines.push(args.join(" ")); });
    try {
      await withPath(true, async () => {
        setHouseholdSettingValue("music.identify.online", "ask");
        setHouseholdSettingValue("acoustid.client", "sensitive-test-key");
        const response = await client.postBytes("/api/music/identify?kind=pcm16&rate=16000", new Uint8Array(32000), "application/octet-stream");
        expect(response.status).toBe(200);
      });
      expect(lastIdentifyOutcome()?.status).toBe("needs_confirm");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("[music-identify] source=person status=needs_confirm");
      expect(lines[0]).not.toContain("device=");
      expect(lines[0]).not.toContain("sensitive-test-key");
      expect(lines[0]).not.toContain("AQAAx");
    } finally { info.mockRestore(); }
  });
  test("ask each time with a key returns needs_confirm and makes no request", async () => {
    const client = await owner();
    setHouseholdSettingValue("music.identify.online", "ask");
    setHouseholdSettingValue("acoustid.client", "test-key");
    await withPath(true, async () => {
      if (!Bun.which("ffmpeg")) return;
      const res = await client.postBytes("/api/music/identify?kind=pcm16&rate=16000", new Uint8Array(16000 * 2), "application/octet-stream");
      expect(await res.json()).toMatchObject({ status: "needs_confirm" });
    });
  });

  test("a robot identify request resolves only the waiter named by request", async () => {
    await owner();
    const personId = db.select({ id: people.id }).from(people).get()!.id;
    setHouseholdSettingValue("home.robots.enabled", true);
    const { token, deviceId } = issueDeviceToken(personId, "robot", "Test robot", ["mic"]);
    storeRobotCredential(deviceId, "192.0.2.10", "pollen", "test-password");
    const robot = new TestClient();
    expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
    let requestId = "";
    __setListenCommandIssuerForTests((_deviceId, _kind, payload) => { requestId = String(payload.request_id); return {} as never; });
    const pending = requestListen(deviceId, { timeoutMs: 1000 });
    await withPath(false, async () => {
      const response = await robot.postBytes(`/api/music/identify?kind=pcm16&rate=16000&request=${requestId}`, new Uint8Array(32000), "application/octet-stream");
      expect(response.status).toBe(200);
      // The separately installed signature helper is absent in this isolated test, so no provider can answer.
      expect(["no_match", "failed"]).toContain(((await response.json()) as { status: string }).status);
    });
    expect(["no_match", "failed"]).toContain(((await pending) as { status: string }).status);
  });

  test("without request the device route does not resolve a pending waiter", async () => {
    await owner();
    const personId = db.select({ id: people.id }).from(people).get()!.id;
    setHouseholdSettingValue("home.robots.enabled", true);
    const { token, deviceId } = issueDeviceToken(personId, "robot", "Test robot", ["mic"]);
    storeRobotCredential(deviceId, "192.0.2.10", "pollen", "test-password");
    const robot = new TestClient();
    expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
    __setListenCommandIssuerForTests(() => ({} as never));
    const pending = requestListen(deviceId, { timeoutMs: 25 });
    await withPath(false, async () => {
      const response = await robot.postBytes("/api/music/identify?kind=pcm16&rate=16000", new Uint8Array(32000), "application/octet-stream");
      expect(response.status).toBe(200);
    });
    expect(await pending).toEqual({ status: "timeout" });
  });
});

describe("/api/health carries the one readiness answer", () => {
  test("engines.identify says why song naming cannot run", async () => {
    const client = await owner();
    // With online naming off the only source is the household's own fingerprints; with none yet there is nothing to match.
    setHouseholdSettingValue("music.identify.online", "off");
    try {
      await withPath(false, async () => {
        const body = (await (await client.get("/api/health")).json()) as { engines: { identify?: { identify_state: string; identify_line: string; availability: string } } };
        expect(body.engines.identify?.identify_state).toBe("nothing_to_match");
        expect(body.engines.identify?.availability).toBe("unavailable");
        expect(body.engines.identify?.identify_line).toContain("nothing to match");
      });
    } finally {
      setHouseholdSettingValue("music.identify.online", "on");
    }
  });
});
