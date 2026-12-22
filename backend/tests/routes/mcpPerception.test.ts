import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createApiKey } from "@/lib/apiKeys";
import { __setPerceptionDepsForTests } from "@/routes/perception";
import { app } from "@/app";
import type { RecognitionRequest } from "@maipai/spec/gen/ts/recognition-request.js";
import type { PersonRow } from "@/types";

const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]).toString("base64");
const RESULT = { source_id: "source-agent", at: new Date().toISOString(), narration: "A UPS van is in the driveway.", confidence: 0.8, tiers: [], withheld: [] };
let seen: RecognitionRequest[] = [];
beforeEach(() => { resetDb(); seen = []; __setPerceptionDepsForTests({ recognize: (async (r: RecognitionRequest) => { seen.push(r); return RESULT; }) as never, recent: () => [RESULT] as never }); });
afterEach(() => __setPerceptionDepsForTests(null));

const at = (address: string) => ({ server: { requestIP: () => ({ address, family: "IPv4", port: 1 }) } });
async function keyFor(scopes: ("perception" | "turn")[]) {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  return createApiKey(row, { name: "Agent", scopes, expires_in_days: 30 }).secret;
}
const rpc = (secret: string | null, body: unknown, address = "127.0.0.1") => app.request("https://localhost/mcp", {
  method: "POST",
  headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
  body: JSON.stringify(body),
}, at(address));
const text = async (res: Response) => ((await res.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text;

describe("the Home MCP server", () => {
  test("tools/list names recognize and recent_camera_events for a perception key", async () => {
    const res = await rpc(await keyFor(["perception"]), { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(200);
    const names = ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name).sort();
    expect(names).toEqual(["recent_camera_events", "recognize"]);
  });

  test("no key, or a key without the perception scope, is refused", async () => {
    expect((await rpc(null, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    expect((await rpc(await keyFor(["turn"]), { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });

  test("recognize calls through with surface agent, no names, learn off", async () => {
    const res = await rpc(await keyFor(["perception"]), { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "recognize", arguments: { image_base64: JPEG_B64, zone: "driveway" } } });
    expect(res.status).toBe(200);
    const body = await text(res);
    expect(JSON.parse(body).narration).toBe("A UPS van is in the driveway.");
    expect(seen[0]!.context).toMatchObject({ surface: "agent", asker_id: null, learn: false });
  });

  test("recent_camera_events returns the ring", async () => {
    const res = await rpc(await keyFor(["perception"]), { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "recent_camera_events", arguments: {} } });
    expect(JSON.parse(await text(res))).toHaveLength(1);
  });
});
