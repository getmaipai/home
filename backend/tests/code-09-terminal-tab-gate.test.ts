// CODE-09 slice 2 (end-state note, reachability checklist): chat's workspace tabs offer Terminal only when the session view says terminal_allowed.
// This is the server half through the real route a chat thread reads: a teen or child gets no terminal with the guardian-held switch off (or a
// stored ON the minor wrote), an adult gets it, and a guardian's own yes opens it for a minor.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createGrant } from "@/lib/grants";
import { createCodingSession } from "@/lib/codingSessions";
import { setValue, writeLayerRow } from "@/lib/settings";
import { terminalRelays } from "@/routes/codingTerminal";
import { startRig } from "./codingRig";
import type { PersonRow } from "@/types";

beforeEach(() => { startRig(); });
afterEach(() => { terminalRelays.closeForPerson("x"); });

const local = { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } };
const json = { host: "localhost", "content-type": "application/json" };
async function boot() {
  const res = await app.request("https://localhost/api/auth/setup", { method: "POST", headers: json, body: JSON.stringify({ displayName: "Marlow", secret: "1234" }) }, local);
  const boss = db.select().from(people).where(eq(people.displayName, "Marlow")).get() as PersonRow;
  const bossCookie = res.headers.get("set-cookie")!.split(";")[0]!;
  async function add(displayName: string, role: "teen" | "child" | "adult", secret: string) {
    const made = await app.request("https://localhost/api/people", { method: "POST", headers: { ...json, cookie: bossCookie }, body: JSON.stringify({ displayName, role, secret }) }, local);
    const { id } = (await made.json()) as { id: string };
    const verified = await app.request("https://localhost/api/auth/verify-secret", { method: "POST", headers: json, body: JSON.stringify({ personId: id, secret }) }, local);
    const row = db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
    expect(createGrant({ id: boss.id, role: "owner" }, { person: row.id, action: "use:code", effect: "allow" }).ok).toBe(true);
    return { row, cookie: verified.headers.get("set-cookie")!.split(";")[0]! };
  }
  return { boss, teen: await add("Pippa", "teen", "5678"), child: await add("Sprout", "child", "9012"), adult: await add("Nadia", "adult", "3456") };
}
const ok = { repo: { kind: "none" as const, base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12", title: "Fix" };
async function allowed(id: string, cookie: string): Promise<unknown> {
  const res = await app.request(`https://localhost/api/code/sessions/${id}`, { headers: { host: "localhost", cookie } }, local);
  if (res.status !== 200) return `status ${res.status}`;
  return ((await res.json()) as { terminal_allowed: boolean }).terminal_allowed;
}

test("an adult sees the terminal in the session view the chat tabs read", async () => {
  const { adult } = await boot();
  const session = createCodingSession(adult.row, ok);
  expect(await allowed(session.id, adult.cookie)).toBe(true);
});

test("a teen or child gets no terminal while the guardian-held switch is off, including a stored ON the minor wrote or one with no writer", async () => {
  const { teen, child } = await boot();
  for (const minor of [teen, child]) {
    const session = createCodingSession(minor.row, ok);
    expect(await allowed(session.id, minor.cookie)).not.toBe(true);
    writeLayerRow(minor.row.id, "coding.person.terminal", "true", minor.row.id); // written by the minor
    expect(await allowed(session.id, minor.cookie)).not.toBe(true);
    writeLayerRow(minor.row.id, "coding.person.terminal", "true"); // no writer recorded
    expect(await allowed(session.id, minor.cookie)).not.toBe(true);
  }
});

test("a guardian's own yes opens the terminal for a minor and turning it off closes it again", async () => {
  const { boss, teen } = await boot();
  const session = createCodingSession(teen.row, ok);
  expect(setValue(boss, `person:${teen.row.id}`, "coding.person.terminal", true).ok).toBe(true);
  expect(await allowed(session.id, teen.cookie)).toBe(true);
  expect(setValue(boss, `person:${teen.row.id}`, "coding.person.terminal", false).ok).toBe(true);
  expect(await allowed(session.id, teen.cookie)).not.toBe(true);
});
