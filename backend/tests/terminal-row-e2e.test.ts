// terminal-row: the guardian-held terminal switch driven the way the Settings page drives it, through the real routes. The teen reads the row
// (held), cannot write it; the owner writes it for the teen; the teen's connect check then accepts, and after the owner turns it off it refuses.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createGrant } from "@/lib/grants";
import { createCodingSession } from "@/lib/codingSessions";
import { writeLayerRow } from "@/lib/settings";
import { terminalRelays } from "@/routes/codingTerminal";
import { startRig } from "./codingRig";
import type { PersonRow } from "@/types";

beforeEach(() => { startRig(); });
afterEach(() => { terminalRelays.closeForPerson("x"); });

const local = { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } };
const json = (cookie: string) => ({ host: "localhost", "content-type": "application/json", cookie });
async function boot() {
  const res = await app.request("https://localhost/api/auth/setup", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ displayName: "Marlow", secret: "1234" }) }, local);
  const bossCookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const boss = db.select().from(people).where(eq(people.displayName, "Marlow")).get() as PersonRow;
  const made = await app.request("https://localhost/api/people", { method: "POST", headers: json(bossCookie), body: JSON.stringify({ displayName: "Pippa", role: "teen", secret: "5678" }) }, local);
  const { id } = (await made.json()) as { id: string };
  const verified = await app.request("https://localhost/api/auth/verify-secret", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ personId: id, secret: "5678" }) }, local);
  const teen = db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
  expect(createGrant({ id: boss.id, role: "owner" }, { person: teen.id, action: "use:code", effect: "allow" }).ok).toBe(true);
  return { boss, teen, bossCookie, teenCookie: verified.headers.get("set-cookie")!.split(";")[0]! };
}
const put = (cookie: string, scope: string, value: boolean) => app.request("https://localhost/api/settings", { method: "PUT", headers: json(cookie), body: JSON.stringify({ scope, key: "coding.person.terminal", value }) }, local);
const row = async (cookie: string, scope: string) => {
  const res = await app.request(`https://localhost/api/settings?scope=${encodeURIComponent(scope)}`, { headers: { host: "localhost", cookie } }, local);
  return ((await res.json()) as Array<Record<string, unknown>>).find((r) => r.key === "coding.person.terminal");
};
const connect = (id: string, cookie: string) => app.request(`https://localhost/api/code/sessions/${id}/terminal`, { headers: { host: "localhost", origin: "https://localhost", cookie } }, local);
const sessionInput = { repo: { kind: "none" as const, base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12", title: "Fix" };

test("the teen sees the row held and cannot turn it on; the owner's yes opens the connect check, the owner's no closes it", async () => {
  const { teen, bossCookie, teenCookie } = await boot();
  const scope = `person:${teen.id}`;
  const session = createCodingSession(teen, sessionInput);
  expect(await row(teenCookie, scope)).toMatchObject({ value: false, locked: true });
  expect([401, 403]).toContain((await put(teenCookie, scope, true)).status);
  expect((await row(teenCookie, scope))).toMatchObject({ value: false });
  expect((await connect(session.id, teenCookie)).status).toBe(403);

  expect((await put(bossCookie, scope, true)).status).toBe(200);
  expect(await row(teenCookie, scope)).toMatchObject({ value: true, locked: true });
  expect((await connect(session.id, teenCookie)).status).not.toBe(403);

  expect((await put(bossCookie, scope, false)).status).toBe(200);
  expect(await row(teenCookie, scope)).toMatchObject({ value: false, locked: true });
  expect((await connect(session.id, teenCookie)).status).toBe(403);
});

test("an ON the teen wrote before the switch was guardian-held reads off with the reason, and the connect check refuses", async () => {
  const { teen, teenCookie } = await boot();
  const session = createCodingSession(teen, sessionInput);
  writeLayerRow(teen.id, "coding.person.terminal", "true", teen.id);
  expect(await row(teenCookie, `person:${teen.id}`)).toMatchObject({ value: false, locked: true, reason: "Off until a guardian turns it on." });
  expect((await connect(session.id, teenCookie)).status).toBe(403);
});

const readOne = (cookie: string, scope: string) => app.request(`https://localhost/api/settings?scope=${encodeURIComponent(scope)}&key=coding.person.terminal`, { headers: { host: "localhost", cookie } }, local);

test("the owner reads the teen's terminal switch alone, so the access page can show it; the rest of the teen's settings stay private", async () => {
  const { teen, bossCookie, teenCookie } = await boot();
  const scope = `person:${teen.id}`;
  const before = await readOne(bossCookie, scope);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject([{ key: "coding.person.terminal", value: false }]);
  expect((await put(bossCookie, scope, true)).status).toBe(200);
  expect(await (await readOne(bossCookie, scope)).json()).toMatchObject([{ key: "coding.person.terminal", value: true }]);
  // Only that one key: the teen's whole scope is still closed to the owner, and another key filter is still refused.
  expect((await app.request(`https://localhost/api/settings?scope=${encodeURIComponent(scope)}`, { headers: { host: "localhost", cookie: bossCookie } }, local)).status).toBe(403);
  expect((await app.request(`https://localhost/api/settings?scope=${encodeURIComponent(scope)}&key=chat.photo_uploads`, { headers: { host: "localhost", cookie: bossCookie } }, local)).status).toBe(400);
  // The teen reads their own as before; a teen cannot read the owner's through this door.
  expect((await readOne(teenCookie, scope)).status).toBe(200);
  const sage = db.select().from(people).where(eq(people.role, "owner")).get() as PersonRow;
  expect((await readOne(teenCookie, `person:${sage.id}`)).status).toBe(403);
});

test("the door is for a minor's switch only: the owner cannot read an adult's switch through it, and an adult who is not an owner or admin cannot read a teen's", async () => {
  const { boss, teen, bossCookie } = await boot();
  const made = await app.request("https://localhost/api/people", { method: "POST", headers: json(bossCookie), body: JSON.stringify({ displayName: "Oliver", role: "adult", secret: "9012" }) }, local);
  const { id } = (await made.json()) as { id: string };
  const verified = await app.request("https://localhost/api/auth/verify-secret", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ personId: id, secret: "9012" }) }, local);
  const adultCookie = verified.headers.get("set-cookie")!.split(";")[0]!;
  expect((await readOne(bossCookie, `person:${id}`)).status).toBe(403);
  expect((await readOne(adultCookie, `person:${teen.id}`)).status).toBe(403);
  expect(boss.id).not.toBe(id);
});

test("only the exact key opens the door: lists, wildcards, other cases, prefixes, repeats and array forms all stay refused for an owner reading a teen", async () => {
  const { teen, bossCookie } = await boot();
  const scope = encodeURIComponent(`person:${teen.id}`);
  const get = async (query: string) => (await app.request(`https://localhost/api/settings?scope=${scope}${query}`, { headers: { host: "localhost", cookie: bossCookie } }, local)).status;
  const bad = [
    "&key=chat.photo_uploads,coding.person.terminal", "&key=coding.person.terminal,chat.photo_uploads", "&key=*", "&key=CODING.PERSON.TERMINAL",
    "&key=coding.person", "&key=coding.person.terminal.x", "&key=coding.person.termina", "&key=chat.photo_uploads&key=coding.person.terminal",
    "&key=coding.person.terminal&key=chat.photo_uploads", "&key[]=coding.person.terminal", "&key=", "",
  ];
  for (const query of bad) expect([query, [400, 403].includes(await get(query))]).toEqual([query, true]);
  expect(await get("&key=coding.person.terminal")).toBe(200);
});

test("a soft-deleted teen's switch is not readable through the door", async () => {
  const { teen, bossCookie } = await boot();
  db.update(people).set({ deletedAt: new Date().toISOString() }).where(eq(people.id, teen.id)).run();
  const res = await app.request(`https://localhost/api/settings?scope=${encodeURIComponent(`person:${teen.id}`)}&key=coding.person.terminal`, { headers: { host: "localhost", cookie: bossCookie } }, local);
  expect([400, 403]).toContain(res.status);
});
