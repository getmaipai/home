import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { startStackFixture } from "../stackFixture";

beforeEach(() => { resetDb(); __resetLlmSupervisorForTests(); });
afterEach(() => { __resetStackEngineForTests(); __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

async function clientAndModel() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  db.update(people).set({ role: "owner" }).where(eq(people.id, actor.id)).run();
  return client;
}

async function withStub<T>(run: (client: TestClient, stub: Awaited<ReturnType<typeof import("@maipai/spec/llm/ts/stubServer.js").startStubLlmServer>> & { seen: string[] }) => Promise<T>): Promise<T> {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const seen: string[] = [];
  const stub = startStubLlmServer(0, { scriptedChatReply: (request) => { seen.push(request.model); return "A real model answer."; } });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  const fixture = startStackFixture({
    "GET /stack/v1/roles": () => Response.json({ roles: [{ id: "chat", state: { state: "ready", since: "test" }, model: { id: "served-model-test" } }] }),
    "POST /v1/chat/completions": async (request) => {
      const response = await fetch(`${stub.url}/v1/chat/completions`, { method: "POST", headers: request.headers, body: await request.arrayBuffer() });
      const headers = new Headers(response.headers); headers.set("x-maipai-model", "served-model-test"); headers.set("x-maipai-engine", "test");
      return new Response(response.body, { status: response.status, headers });
    },
    "*": () => Response.json({ roles: [] }),
  });
  __setStackClientForTests(fixture.client);
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  try { return await run(await clientAndModel(), Object.assign(stub, { seen })); }
  finally { fixture.stop(); await stub.stop(); }
}

describe("OPS-08 served model response header", () => {
  test("written and streaming turns report the model id seen by the stub", async () => {
    await withStub(async (client, stub) => {
      const written = await client.post("/api/turn", { surface: "chat", text: "Say hello" });
      if (written.status !== 200) throw new Error(`written turn failed: ${await written.text()}`);
      expect(await written.clone().json()).toMatchObject({ source: "model" });
      expect(written.headers.get("x-served-model")).toBe(stub.seen.at(-1) ?? null);
      expect(stub.seen.at(-1)).toBe("served-model-test");

      const streamed = await client.post("/api/turn/stream", { surface: "chat", text: "Say hello again" });
      expect(streamed.status).toBe(200);
      await streamed.text();
      expect(streamed.headers.get("x-served-model")).toBe(stub.seen.at(-1) ?? null);
    });
  }, 30_000);

  test("spoken turns report the answering model and canned turns omit the header", async () => {
    await withStub(async (client, stub) => {
      const spoken = await client.post("/api/turn", { text: "Hello", spoken: true, surface: "chat" });
      expect(spoken.headers.get("x-served-model")).toBe(stub.seen.at(-1) ?? null);
      expect(stub.seen.at(-1)).toBe("served-model-test");
    });

    const client = await clientAndModel();
    const canned = await client.post("/api/turn", { surface: "chat", text: "The current time is 8:00 AM." });
    expect(canned.headers.get("x-served-model")).toBeNull();
  }, 30_000);
});
