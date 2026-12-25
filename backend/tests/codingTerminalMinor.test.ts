// W3-F: a minor opens the terminal only while a guardian's own write says yes. A stored ON the minor wrote (or that carries no writer) is OFF; every connect
// asks again, and an open socket is closed by the 5 second recheck once the guardian turns it off.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { websocket } from "hono/bun";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createGrant } from "@/lib/grants";
import { createCodingSession } from "@/lib/codingSessions";
import { getPersonSettingValue, listValues, setValue, setHouseholdSettingValue, writeLayerRow } from "@/lib/settings";
import { guardianTerminalOn } from "@/lib/codingTerminalRelay";
import { terminalRelays } from "@/routes/codingTerminal";
import { person, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

let home: ReturnType<typeof Bun.serve> | null = null;
let stack: ReturnType<typeof Bun.serve> | null = null;
beforeEach(() => { startRig(); });
afterEach(() => { terminalRelays.closeForPerson("x"); home?.stop(true); stack?.stop(true); home = stack = null; });

const local = { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } };
async function boot() {
  const res = await app.request("https://localhost/api/auth/setup", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ displayName: "Marlow", secret: "1234" }) }, local);
  const boss = db.select().from(people).where(eq(people.displayName, "Marlow")).get() as PersonRow;
  const made = await app.request("https://localhost/api/people", { method: "POST", headers: { host: "localhost", "content-type": "application/json", cookie: res.headers.get("set-cookie")!.split(";")[0]! }, body: JSON.stringify({ displayName: "Pippa", role: "teen", secret: "5678" }) }, local);
  const { id } = (await made.json()) as { id: string };
  const verified = await app.request("https://localhost/api/auth/verify-secret", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ personId: id, secret: "5678" }) }, local);
  const teen = db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
  expect(createGrant({ id: boss.id, role: "owner" }, { person: teen.id, action: "use:code", effect: "allow" }).ok).toBe(true);
  return { boss, teen, cookie: verified.headers.get("set-cookie")!.split(";")[0]! };
}
const attempt = (id: string, cookie: string) => app.request(`https://localhost/api/code/sessions/${id}/terminal`, { headers: { host: "localhost", origin: "https://localhost", cookie } }, local);
const ok = { repo: { kind: "none" as const, base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12", title: "Fix" };

test("a teen's own stored ON, or one with no writer, does not open the terminal; a guardian's ON does, and turning it off refuses the next connect", async () => {
  const { boss, teen, cookie } = await boot();
  const session = createCodingSession(teen, ok);
  writeLayerRow(teen.id, "coding.person.terminal", "true", teen.id); // what the teen could write before the switch was guardian-held
  expect(getPersonSettingValue(teen, "coding.person.terminal")).toBe(true);
  expect(guardianTerminalOn(teen.id)).toBe(false);
  const shown = () => { const r = listValues(teen, `person:${teen.id}`); return r.ok ? r.value.find((x) => x.key === "coding.person.terminal") : undefined; };
  expect(shown()).toMatchObject({ value: false, locked: true }); // the teen's own page shows it off and held
  expect((await attempt(session.id, cookie)).status).toBe(403);
  writeLayerRow(teen.id, "coding.person.terminal", "true"); // no writer recorded at all
  expect((await attempt(session.id, cookie)).status).toBe(403);
  expect(setValue(boss, `person:${teen.id}`, "coding.person.terminal", true).ok).toBe(true);
  expect(guardianTerminalOn(teen.id)).toBe(true);
  expect(shown()).toMatchObject({ value: true, locked: true });
  expect((await attempt(session.id, cookie)).status).not.toBe(403); // past the refusals (a plain request is not a websocket upgrade)
  expect(setValue(boss, `person:${teen.id}`, "coding.person.terminal", false).ok).toBe(true);
  expect((await attempt(session.id, cookie)).status).toBe(403);
});

test("an open terminal closes within the recheck once the guardian turns the switch off", async () => {
  const { boss, teen, cookie } = await boot();
  const session = createCodingSession(teen, ok);
  expect(setValue(boss, `person:${teen.id}`, "coding.person.terminal", true).ok).toBe(true);
  stack = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req, server) { return server.upgrade(req, { data: undefined }) ? undefined : new Response("no", { status: 400 }); }, websocket: { message(ws, m) { ws.send(m); } } });
  setHouseholdSettingValue("engines.stack.url", `http://127.0.0.1:${stack.port}`);
  home = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, server) => app.fetch(req, server), websocket });
  const host = `127.0.0.1:${home.port}`;
  const page = new WebSocket(`ws://${host}/api/code/sessions/${session.id}/terminal`, { headers: { cookie, origin: `http://${host}` } } as never);
  const closed = new Promise<number>((resolve) => { page.onclose = (event) => resolve(event.code); });
  await new Promise<void>((resolve, reject) => { page.onopen = () => resolve(); page.onerror = () => reject(new Error("no upgrade")); });
  expect(setValue(boss, `person:${teen.id}`, "coding.person.terminal", false).ok).toBe(true);
  expect(await closed).toBe(1008);
}, 30_000);

test("the stamp counts only while the stamping person is a live owner or admin right now", async () => {
  const { teen } = await boot();
  const admin = person("owner");
  expect(setValue(admin, `person:${teen.id}`, "coding.person.terminal", true).ok).toBe(true);
  const who = () => db.select().from(people).where(eq(people.id, admin.id));
  expect(guardianTerminalOn(teen.id)).toBe(true);
  who().all(); db.update(people).set({ role: "adult" }).where(eq(people.id, admin.id)).run();
  expect(guardianTerminalOn(teen.id)).toBe(false); // demoted
  db.update(people).set({ role: "owner" }).where(eq(people.id, admin.id)).run();
  expect(guardianTerminalOn(teen.id)).toBe(true); // restored role
  db.update(people).set({ deletedAt: new Date().toISOString() }).where(eq(people.id, admin.id)).run();
  expect(guardianTerminalOn(teen.id)).toBe(false); // soft-deleted keeps the role
  db.update(people).set({ deletedAt: null }).where(eq(people.id, admin.id)).run();
  expect(guardianTerminalOn(teen.id)).toBe(true); // live again
  db.delete(people).where(eq(people.id, admin.id)).run();
  expect(guardianTerminalOn(teen.id)).toBe(false); // erased
});

test("an admin who looks at a child's switch sees what the gate sees: a stored ON no guardian wrote reads off", async () => {
  const { boss } = await boot();
  const kid = person("child");
  writeLayerRow(kid.id, "coding.person.terminal", "true");
  const row = () => { const r = listValues(boss, `person:${kid.id}`); return r.ok ? r.value.find((x) => x.key === "coding.person.terminal") : undefined; };
  expect(row()).toMatchObject({ value: false });
  expect(setValue(boss, `person:${kid.id}`, "coding.person.terminal", true).ok).toBe(true);
  expect(row()).toMatchObject({ value: true });
  expect(row()?.locked).toBeFalsy();
});
