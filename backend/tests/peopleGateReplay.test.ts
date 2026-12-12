// HP1 proof `people-gate-v0`: Reachy's host replays recorded scenes (face boxes, direction, speech) into this hub over a real socket.
// The hub is the test hub (own database, stub engine), never the live hub. The host half lives in getmaipai/reachy-mini; point
// MAIPAI_REACHY_HOST_DIR at its `host/` folder (scripts/people-gate-proof.sh there does it). Without it the test skips.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setValue, setHouseholdSettingValue } from "@/lib/settings";
import { DEVICE_PEOPLE_GATE_KEY } from "@/settings/peopleGateKeys";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";

const hostDir = process.env.MAIPAI_REACHY_HOST_DIR ?? "";
const ready = hostDir !== "" && existsSync(join(hostDir, ".venv", "bin", "python"));

describe.skipIf(!ready)("people-gate-v0: host replay against this hub", () => {
  let stop: () => Promise<void> = async () => {};
  let url = "";
  let cookie = "";

  beforeAll(async () => {
    resetDb();
    __resetLlmSupervisorForTests();
    const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
    const stub = startStubLlmServer(0, { scriptedChatReply: () => "Hello there." });
    process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    setHouseholdSettingValue("home.robots.enabled", true);
    const { token, deviceId } = issueDeviceToken(sage.id, "robot", "Reachy Mini", ["no_vendor_login"]);
    expect(setValue(sage, `device:${deviceId}`, DEVICE_PEOPLE_GATE_KEY, true).ok).toBe(true);
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, srv) => app.fetch(req, { server: srv }) });
    url = `http://127.0.0.1:${server.port}`;
    const redeem = await fetch(`${url}/api/auth/devices/redeem`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
    expect(redeem.status).toBe(200);
    cookie = /session=([^;]+)/.exec(redeem.headers.get("set-cookie") ?? "")![1]!;
    stop = async () => { await server.stop(true); await stub.stop(); __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; };
  });
  afterAll(async () => { await stop(); });

  test("PASS: tv_only_replies=0 one_person_replies>=5 face_silent_replies=0 align_ms<=100", async () => {
    const proc = Bun.spawn([join(hostDir, ".venv", "bin", "python"), "-m", "maipai_body.people.replay", "--fixtures", join(hostDir, "tests", "fixtures", "people"), "--hub", url, "--cookie", cookie], { cwd: hostDir, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    console.log(out.trim());
    expect(err.slice(-400)).toBe("");
    expect(out).toMatch(/^people-gate-v0: PASS tv_only_replies=0 one_person_replies=(5|6) face_silent_replies=0 align_ms=\d+/m);
    expect(code).toBe(0);
  }, 120_000);
});
