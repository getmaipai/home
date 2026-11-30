// HOME-BROWSER-02: the relay on real sockets. A fake Stack viewer socket (it records the headers it was opened with and every input message), Home's
// app on a real Bun.serve, and a real WebSocket client holding a signed-in cookie.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { websocket } from "hono/bun";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setHomeViewTokenForTests } from "@/lib/stack/homeViewToken";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const TOKEN = "relay-test-token-0123456789";
let fakeStack: ReturnType<typeof Bun.serve> | null = null;
let home: ReturnType<typeof Bun.serve> | null = null;
let stackHeaders: Record<string, string> = {};
let stackReceived: string[] = [];
let stackSocketOpen = 0;
let stackPaths: string[] = [];

beforeEach(() => {
  resetDb(); stackHeaders = {}; stackReceived = []; stackSocketOpen = 0; stackPaths = [];
  __setHomeViewTokenForTests(TOKEN);
  fakeStack = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request, server) { stackPaths.push(new URL(request.url).pathname); stackHeaders = Object.fromEntries(request.headers); return server.upgrade(request, { data: undefined } as never) ? undefined : new Response("no", { status: 400 }); },
    websocket: {
      open(socket) { stackSocketOpen++; socket.send(JSON.stringify({ t: "state", controller: "person", address: "about:blank" })); socket.send(new Uint8Array([0xff, 0xd8, 1, 2, 3])); socket.send(new Uint8Array(3_100_000)); },
      message(socket, message) { stackReceived.push(String(message)); if (String(message).startsWith('{"t":"copy"')) socket.send(JSON.stringify({ t: "clip", id: 4, text: "s".repeat(9000) })); },
      close() { stackSocketOpen--; },
    },
  });
  setHouseholdSettingValue("engines.stack.url", `http://127.0.0.1:${fakeStack.port}`);
  home = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, websocket });
});
afterEach(() => { home?.stop(true); fakeStack?.stop(true); __setHomeViewTokenForTests(undefined); });

async function admin() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, cookie: client.getCookie()!, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const open = (cookie: string, origin?: string, id = "person-abcd1234") =>
  new WebSocket(`ws://127.0.0.1:${home!.port}/api/browser/stack/sessions/${id}/stream`, { headers: { cookie, ...(origin === undefined ? {} : { origin }) } } as never);
const opened = (ws: WebSocket) => new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("refused")); });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the viewer relay", () => {
  test("a same-origin admin gets the Stack's state and a frame, the oversized frame is dropped, and input reaches the Stack with Home's token", async () => {
    const { cookie } = await admin();
    const ws = open(cookie, `http://127.0.0.1:${home!.port}`);
    const got: Array<string | number> = [];
    ws.binaryType = "arraybuffer";
    ws.onmessage = (event) => got.push(typeof event.data === "string" ? event.data : (event.data as ArrayBuffer).byteLength);
    await opened(ws);
    await wait(300);
    expect(got).toContain(JSON.stringify({ t: "state", controller: "person", address: "about:blank" }));
    expect(got).toContain(5);
    expect(got).not.toContain(3_100_000);
    ws.send('{"t":"pointer","type":"down","x":3,"y":4}');
    ws.send('{"t":"eval","code":"1"}');
    ws.send("not json");
    await wait(200);
    expect(stackReceived).toEqual(['{"t":"pointer","type":"down","x":3,"y":4}']);
    expect(stackHeaders["x-maipai-home-token"]).toBe(TOKEN);
    expect(stackPaths[0]).toBe("/stack/v1/browser/sessions/person-abcd1234/stream");
    expect(stackHeaders["cookie"]).toBeUndefined(); // the person's cookie never goes to the Stack
    ws.close();
  });

  test("the clipboard bridge crosses: a long paste goes up to the Stack, and the selection it answers a copy with comes back down whole", async () => {
    const { cookie } = await admin();
    const ws = open(cookie, `http://127.0.0.1:${home!.port}`);
    const got: string[] = [];
    ws.onmessage = (event) => { if (typeof event.data === "string") got.push(event.data); };
    await opened(ws);
    await wait(300); // the Stack side opens a moment after the page's
    const big = JSON.stringify({ t: "paste", text: "line\n".repeat(3000) });
    ws.send(big);
    ws.send(JSON.stringify({ t: "paste", text: "x".repeat(16_001) })); // over the cap: dropped here, never reaches the Stack
    ws.send('{"t":"copy","id":4}');
    await wait(400);
    expect(stackReceived).toContain(big);
    expect(stackReceived.filter((m) => m.startsWith('{"t":"paste"'))).toHaveLength(1);
    const clip = got.find((m) => m.startsWith('{"t":"clip"'));
    expect(clip).toBeTruthy();
    expect((JSON.parse(clip!) as { text: string }).text).toHaveLength(9000);
    ws.close();
  });

  test("a request from another origin, with no origin, or with no sign-in never reaches the Stack", async () => {
    const { cookie } = await admin();
    await expect(opened(open(cookie, "https://evil.example"))).rejects.toThrow();
    await expect(opened(open(cookie))).rejects.toThrow();
    await expect(opened(open("session=nope", `http://127.0.0.1:${home!.port}`))).rejects.toThrow();
    await expect(opened(open(cookie, `http://127.0.0.1:${home!.port}`, "../x"))).rejects.toThrow();
    await wait(150);
    expect(stackPaths).toHaveLength(0);
  });

  test("a person who is not an admin is refused", async () => {
    const { cookie, actor } = await admin();
    db.update(people).set({ role: "adult" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    await expect(opened(open(cookie, `http://127.0.0.1:${home!.port}`))).rejects.toThrow();
    expect(stackPaths).toHaveLength(0);
  });

  test("a second socket for the same person closes the first, and the Stack side closes when the page does", async () => {
    const { cookie } = await admin();
    const origin = `http://127.0.0.1:${home!.port}`;
    const first = open(cookie, origin); await opened(first);
    const closed = new Promise<void>((resolve) => { first.onclose = () => resolve(); });
    const second = open(cookie, origin); await opened(second);
    await closed;
    await wait(150);
    expect(stackSocketOpen).toBe(1);
    second.close();
    await wait(200);
    expect(stackSocketOpen).toBe(0);
  });

  test("when the Stack is not there the page's socket closes with a reason", async () => {
    const { cookie } = await admin();
    fakeStack!.stop(true);
    const ws = open(cookie, `http://127.0.0.1:${home!.port}`);
    const closed = new Promise<void>((resolve) => { ws.onclose = () => resolve(); });
    await opened(ws).catch(() => undefined);
    await closed;
    expect(ws.readyState).toBe(WebSocket.CLOSED);
  });
});
