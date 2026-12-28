import { afterEach, beforeEach, expect, test } from "bun:test";
import { websocket } from "hono/bun";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { setHouseholdSettingValue } from "@/lib/settings";
import { terminalRelays } from "@/routes/codingTerminal";
import { input, owner, startRig } from "./codingRig";
import { resetDb } from "./reset-db";

let rig: ReturnType<typeof startRig>;
let home: ReturnType<typeof Bun.serve> | null = null;
let stack: ReturnType<typeof Bun.serve> | null = null;
const seen: { path: string; token: string | null; frames: string[] } = { path: "", token: null, frames: [] };

beforeEach(() => {
  resetDb();
  rig = startRig();
  seen.path = ""; seen.token = null; seen.frames = [];
});
afterEach(() => { home?.stop(true); stack?.stop(true); home = stack = null; });

async function signIn(): Promise<string> {
  const res = await app.request("https://localhost/api/auth/setup", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ displayName: "Marlow", secret: "1234" }) }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
  return res.headers.get("set-cookie")!.split(";")[0]!;
}
const me = () => db.select().from(people).where(eq(people.displayName, "Marlow")).get()!;
const ask = (id: string, headers: Record<string, string>) => app.request(`https://localhost/api/code/sessions/${id}/terminal`, { headers: { host: "localhost", origin: "https://localhost", ...headers } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });

test("no sign-in, a foreign page and another person's session are refused before any upgrade", async () => {
  const cookie = await signIn();
  const mine = createCodingSession(me(), input());
  const theirs = createCodingSession(owner(), input());
  expect((await ask(mine.id, {})).status).toBe(401);
  expect((await ask(mine.id, { cookie, origin: "https://elsewhere.example.com" })).status).toBe(403);
  expect((await ask(theirs.id, { cookie })).status).toBe(404);
});

test("a guest with adult controls cannot open a terminal", async () => {
  const cookie = await signIn();
  const session = createCodingSession(me(), input());
  db.update(people).set({ role: "guest", controls: "adult" }).where(eq(people.id, me().id)).run();
  expect((await ask(session.id, { cookie })).status).toBe(403);
});

test("keys reach the Stack's terminal with the Home token, its output comes back, and closing the relay ends both", async () => {
  const cookie = await signIn();
  const session = createCodingSession(me(), input());
  stack = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) { seen.path = new URL(req.url).pathname; seen.token = req.headers.get("x-maipai-home-token"); return server.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 }); },
    websocket: { message(ws, message) { seen.frames.push(typeof message === "string" ? message : new TextDecoder().decode(message)); ws.send(`echo:${seen.frames.at(-1)}`); } },
  });
  setHouseholdSettingValue("engines.stack.url", `http://127.0.0.1:${stack.port}`);
  home = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, server) => app.fetch(req, server), websocket });
  const host = `127.0.0.1:${home.port}`;
  const page = new WebSocket(`ws://${host}/api/code/sessions/${session.id}/terminal`, { headers: { cookie, origin: `http://${host}` } } as never);
  const got: string[] = [];
  const closed = new Promise<number>((resolve) => { page.onclose = (event) => resolve(event.code); });
  page.onmessage = (event) => got.push(String(event.data));
  await new Promise<void>((resolve, reject) => { page.onopen = () => resolve(); page.onerror = () => reject(new Error("no upgrade")); });
  page.send(new TextEncoder().encode("ls\n"));
  page.send(JSON.stringify({ resize: { cols: 80, rows: 24 } }));
  for (let i = 0; i < 100 && got.length < 2; i++) await Bun.sleep(10);
  expect(rig.sandbox.events).toContain(`start:${session.id}`); // the machine exists before the shell is attached
  expect(seen.path).toBe(`/stack/v1/sandboxes/${session.id}/terminal`);
  expect(seen.token?.length).toBeGreaterThanOrEqual(16); // the Home view key, whichever source gave it
  expect(seen.frames).toEqual(["ls\n", '{"resize":{"cols":80,"rows":24}}']);
  expect(got).toEqual(['echo:ls\n', 'echo:{"resize":{"cols":80,"rows":24}}']);
  terminalRelays.closeForSession(session.id);
  expect(await closed).toBe(1000);
});
