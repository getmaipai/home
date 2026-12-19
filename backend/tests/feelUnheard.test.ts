import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { app } from "@/app";
import { websocket } from "hono/bun";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { __resetSileroLoaderForTests, __setSileroLoaderForTests } from "@/lib/sttSession";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetUnheardForTests } from "@/lib/unheardLine";
import { UNHEARD } from "@/lib/unheardLine";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { startStackFixture, type StackFixture } from "./stackFixture";

// FEEL-1: a voice turn that heard sound but got no words speaks one short line, then stays quiet. Driven through the real /api/stt/stream socket.
let fixture: StackFixture | undefined;
beforeEach(() => { resetDb(); __resetUnheardForTests(); __setSileroLoaderForTests(async () => null); });
afterEach(() => { fixture?.stop(); fixture = undefined; __resetStackEngineForTests(); __setStackClientForTests(null); __resetSileroLoaderForTests(); });

function script(text: string) {
  fixture = startStackFixture({ "POST /v1/audio/transcriptions": async () => Response.json({ text }) });
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  __setStackClientForTests(fixture.client);
  // quiet hours a minute at 03:00 so the test does not depend on the wall clock
  setHouseholdSettingValue("household.quiet_hours.from", "03:00");
  setHouseholdSettingValue("household.quiet_hours.to", "03:01");
}

function loud(frames: number): ArrayBuffer {
  const out = new Float32Array(160 * frames);
  for (let i = 0; i < out.length; i++) out[i] = 0.5 * Math.sin(i);
  return out.buffer;
}

async function mumble(ws: WebSocket, events: Record<string, unknown>[]) {
  const before = events.filter((e) => e.t === "no_speech").length;
  ws.send(loud(40));
  ws.send(new Float32Array(160 * 120).buffer);
  const until = Date.now() + 3000;
  while (events.filter((e) => e.t === "no_speech").length === before && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  return events.filter((e) => e.t === "no_speech").slice(before);
}

describe("FEEL-1 say that again", () => {
  test("sound with no words speaks one line; a second mumble inside 20 s gets none", async () => {
    script("");
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, websocket });
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/stt/stream`, { headers: { cookie: client.getCookie()! } });
      const events: Record<string, unknown>[] = [];
      ws.onmessage = (e) => events.push(JSON.parse(e.data as string));
      await new Promise<void>((resolve, reject) => { ws.onerror = reject; ws.onopen = () => resolve(); });
      const until = Date.now() + 3000;
      while (!events.some((e) => e.t === "ready") && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
      const first = await mumble(ws, events);
      expect(first).toHaveLength(1);
      expect(first[0]!.heard_sound).toBe(true);
      expect(UNHEARD).toContain(first[0]!.line as string);
      const second = await mumble(ws, events);
      expect(second).toHaveLength(1);
      expect(second[0]!.line).toBeUndefined();
      ws.close();
    } finally { server.stop(true); }
  });
});
