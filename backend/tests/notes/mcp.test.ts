import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { apiKeys, people, settingsValues, toolAudit } from "@/db/schema";
import { createApiKey, revokeApiKey } from "@/lib/apiKeys";
import { listNotes } from "@/lib/notes/store";
import { setNotesDataRootForTests, vaultPath } from "@/lib/notes/vault";
import { indexVault } from "@/lib/notes/index";
import { app } from "@/app";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

// HOME-08: the read-only notes door for outside agents, on the personal API key mechanism.
let root = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "notes-mcp-")); setNotesDataRootForTests(root); resetDb(); });
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });

const at = (address: string) => ({ server: { requestIP: () => ({ address, family: "IPv4", port: 1 }) } });
const rpc = (secret: string | null, body: unknown, address = "127.0.0.1") => app.request("https://localhost/mcp/notes", {
  method: "POST",
  headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
  body: JSON.stringify(body),
}, at(address));
const call = (secret: string, name: string, args: unknown) => rpc(secret, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } });
const text = async (res: Response) => ((await res.json()) as any).result.content[0].text as string;

function note(owner: string, path: string, title: string, body: string) {
  const vault = { scope: "person" as const, ownerPersonId: owner };
  const file = vaultPath(root, vault, path); mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `---\ntitle: ${title}\nchild_disclosure: adult_only\ntags: []\n---\n# Details\n\n${body}\n`);
  indexVault(vault);
}
const personRow = (id: string) => db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
async function house() {
  const owner = new TestClient();
  const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const ownerId = ((await setup.json()) as { person: { id: string } }).person.id;
  const other = (await (await owner.post("/api/people", { displayName: "Oliver", role: "adult", secret: "0000" })).json()) as { id: string };
  const kid = (await (await owner.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
  return { ownerId, otherId: other.id, kidId: kid.id };
}
const keyOf = (id: string) => createApiKey(personRow(id), { name: "Agent", scopes: ["notes"], expires_in_days: 30 }).secret;

describe("notes MCP door (read only)", () => {
  test("a call without a key, or with a key that lacks the notes scope, is refused", async () => {
    const { ownerId } = await house();
    expect((await rpc(null, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    const turnKey = createApiKey(personRow(ownerId), { name: "Voice", scopes: ["turn"], expires_in_days: 30 }).secret;
    expect((await rpc(turnKey, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });

  test("only the three read tools are listed", async () => {
    const { ownerId } = await house();
    const res = await rpc(keyOf(ownerId), { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(200);
    const names = ((await res.json()) as any).result.tools.map((t: any) => t.name).sort();
    expect(names).toEqual(["notes_list", "notes_read", "notes_search"]);
  });

  test("an adult lists, searches and reads only their own notes, and each call is audited", async () => {
    const { ownerId, otherId } = await house();
    note(ownerId, "tea.md", "Tea", "quartzvalve manual");
    note(otherId, "secret.md", "Oliver private", "quartzvalve diary");
    const key = keyOf(ownerId);
    const listed = await text(await call(key, "notes_list", {}));
    expect(listed).toContain("Tea");
    expect(listed).not.toContain("Oliver private");
    const found = await text(await call(key, "notes_search", { query: "quartzvalve" }));
    expect(found).toContain("Tea");
    expect(found).not.toContain("diary");
    const id = JSON.parse(await text(await call(key, "notes_list", {}))).notes[0].id as string;
    const read = JSON.parse(await text(await call(key, "notes_read", { ref: id })));
    expect(read.content).toContain("quartzvalve manual");
    const rows = db.select().from(toolAudit).where(eq(toolAudit.personId, ownerId)).all().filter((r) => r.tool === "notes_mcp");
    expect(rows.map((r) => r.action).sort()).toEqual(["list", "list", "read", "search"]);
  });

  test("another person's note id is not found", async () => {
    const { ownerId, otherId } = await house();
    note(otherId, "secret.md", "Oliver private", "diary");
    const otherId2 = JSON.parse(await text(await call(keyOf(otherId), "notes_list", {}))).notes[0].id as string;
    const res = await call(keyOf(ownerId), "notes_read", { ref: otherId2 });
    expect(await text(res)).toBe("Note not found.");
  });

  test("a child cannot hold a notes key, and an adult whose notes switch is off is refused", async () => {
    const { ownerId, kidId } = await house();
    expect(() => createApiKey(personRow(kidId), { name: "Kid", scopes: ["notes"], expires_in_days: 30 })).toThrow();
    const key = keyOf(ownerId);
    db.insert(settingsValues).values({ scope: `person:${ownerId}`, key: "access.notes", value: "false", hlc: "1:0:test", source: "admin", updatedAt: new Date().toISOString() }).run();
    expect((await call(key, "notes_list", {})).status).toBe(401);
  });

  test("the door answers on the home network only", async () => {
    const { ownerId } = await house();
    expect((await rpc(keyOf(ownerId), { jsonrpc: "2.0", id: 1, method: "tools/list" }, "203.0.113.9")).status).toBe(403);
  });
});

const refusals = (personId: string) => db.select().from(toolAudit).where(eq(toolAudit.personId, personId)).all().filter((r) => r.tool === "notes_mcp" && r.decision === "never");
const raw = (secret: string, body: string, address = "127.0.0.1") => app.request("https://localhost/mcp/notes", {
  method: "POST", headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${secret}` }, body,
}, at(address));
const keyId = (secret: string) => /^maipai_(key_[a-z0-9]+)_/.exec(secret)![1]!;

describe("notes MCP door: refusals, limits and caps", () => {
  test("a refused call is audited with decision never and no key or note text (403, 413, not found, bad body; a 401 never writes a row)", async () => {
    const { ownerId } = await house();
    note(ownerId, "tea.md", "Tea", "quartzvalve manual");
    const key = keyOf(ownerId);
    // 401: the key's person loses notes access.
    const dead = keyOf(ownerId);
    db.update(apiKeys).set({ revokedAt: new Date().toISOString(), status: "revoked" }).where(eq(apiKeys.id, keyId(dead))).run();
    expect((await rpc(dead, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    // 403: off the home network.
    expect((await rpc(key, { jsonrpc: "2.0", id: 1, method: "tools/list" }, "203.0.113.9")).status).toBe(403);
    // 413: oversized body.
    expect((await raw(key, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", pad: "x".repeat(70_000) }))).status).toBe(413);
    // not found.
    await call(key, "notes_read", { ref: "no-such-note" });
    // bad body.
    expect((await raw(key, "{not json")).status).toBe(400);
    const rows = refusals(ownerId);
    expect(rows.map((r) => r.action).sort()).toEqual(["refused:400", "refused:403", "refused:413", "refused:not_found"]);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(key); expect(dump).not.toContain("maipai_"); expect(dump).not.toContain("quartzvalve"); expect(dump).not.toContain("no-such-note");
  });

  test("the 61st call in a minute is 429 with an audit row; another key is unaffected", async () => {
    const { ownerId, otherId } = await house();
    const key = keyOf(ownerId);
    for (let i = 0; i < 60; i++) expect((await rpc(key, { jsonrpc: "2.0", id: i, method: "tools/list" })).status).toBe(200);
    const limited = await rpc(key, { jsonrpc: "2.0", id: 99, method: "tools/list" });
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as any).error).toContain("60");
    expect(refusals(ownerId).map((r) => r.action)).toContain("refused:429");
    expect((await rpc(keyOf(otherId), { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(200);
  });

  test("notes_list stops at 100 rows and says how many are not shown", async () => {
    const { ownerId } = await house();
    for (let i = 0; i < 103; i++) note(ownerId, `n${i}.md`, `Note ${i}`, `body ${i}`);
    const out = JSON.parse(await text(await call(keyOf(ownerId), "notes_list", {})));
    expect(out.notes).toHaveLength(100);
    expect(out.more_not_shown).toBe(3);
    expect(out.message).toBe("3 more not shown");
  });

  test("notes_read caps content at 32 KB and says so", async () => {
    const { ownerId } = await house();
    note(ownerId, "big.md", "Big", "z".repeat(40_000));
    const key = keyOf(ownerId);
    const id = JSON.parse(await text(await call(key, "notes_list", {}))).notes[0].id as string;
    const read = JSON.parse(await text(await call(key, "notes_read", { ref: id })));
    expect(Buffer.byteLength(read.content)).toBeLessThanOrEqual(32 * 1024);
    expect(read.truncated).toBe(true);
    expect(read.message).toContain("truncated");
  });

  test("an expired key and a revoked key are refused", async () => {
    const { ownerId } = await house();
    const expired = keyOf(ownerId);
    db.update(apiKeys).set({ expiresAt: new Date(Date.now() - 1000).toISOString() }).where(eq(apiKeys.id, keyId(expired))).run();
    expect((await rpc(expired, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    const revoked = keyOf(ownerId);
    revokeApiKey(ownerId, keyId(revoked));
    expect((await rpc(revoked, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
  });

  test("an adult sees an adult-only household note through the door; a child with notes on does not", async () => {
    const { ownerId, kidId } = await house();
    const vault = { scope: "household" as const };
    const file = vaultPath(root, vault, "wifi.md"); mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "---\ntitle: Wifi\nchild_disclosure: adult_only\ntags: []\n---\n# Details\n\nrouter password hint\n");
    indexVault(vault);
    expect(await text(await call(keyOf(ownerId), "notes_list", {}))).toContain("Wifi");
    db.insert(settingsValues).values({ scope: `person:${kidId}`, key: "access.notes", value: "true", hlc: "1:0:test", source: "admin", updatedAt: new Date().toISOString() }).run();
    // A child cannot hold a notes key, so the door itself cannot be reached by one; the filter is checked on the library the door calls.
    expect(listNotes({ id: kidId, role: "child" }).map((n) => n.title)).not.toContain("Wifi");
  });

  test("a JSON-RPC batch is rejected cleanly and a malformed body gets a clean error", async () => {
    const { ownerId } = await house();
    const key = keyOf(ownerId);
    const batch = await raw(key, JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list" }, { jsonrpc: "2.0", id: 2, method: "tools/list" }]));
    expect(batch.status).toBe(400);
    expect(((await batch.json()) as any).error.message).toContain("one request at a time");
    const bad = await raw(key, "{not json");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).error.code).toBe(-32700);
  });

  test("a notes key cannot be made together with another scope", async () => {
    const { ownerId } = await house();
    expect(() => createApiKey(personRow(ownerId), { name: "Mixed", scopes: ["notes", "turn"], expires_in_days: 30 })).toThrow();
    expect(() => createApiKey(personRow(ownerId), { name: "Long", scopes: ["notes"], expires_in_days: 365 })).toThrow();
  });

  test("a wrong secret on a real key id writes no audit row, however often it is sent", async () => {
    const { ownerId } = await house();
    const real = keyOf(ownerId);
    const forged = `maipai_${keyId(real)}_${"A".repeat(52)}`;
    for (let i = 0; i < 200; i++) expect((await rpc(forged, { jsonrpc: "2.0", id: i, method: "tools/list" })).status).toBe(401);
    expect(db.select().from(toolAudit).where(eq(toolAudit.personId, ownerId)).all().filter((r) => r.tool === "notes_mcp")).toHaveLength(0);
    // A revoked or expired key with the true secret is also a 401 with no row.
    revokeApiKey(ownerId, keyId(real));
    expect((await rpc(real, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    expect(db.select().from(toolAudit).where(eq(toolAudit.personId, ownerId)).all().filter((r) => r.tool === "notes_mcp")).toHaveLength(0);
  });

  test("a verified key hammered past the limit writes at most one 429 row a minute", async () => {
    const { ownerId } = await house();
    const key = keyOf(ownerId);
    for (let i = 0; i < 60; i++) await rpc(key, { jsonrpc: "2.0", id: i, method: "tools/list" });
    for (let i = 0; i < 50; i++) expect((await rpc(key, { jsonrpc: "2.0", id: 100 + i, method: "tools/list" })).status).toBe(429);
    expect(refusals(ownerId).filter((r) => r.action === "refused:429")).toHaveLength(1);
  });

  test("a notes key does not open any other bearer door", async () => {
    const { ownerId } = await house();
    const key = keyOf(ownerId);
    const chat = await app.request("https://localhost/v1/chat/completions", { method: "POST", headers: { host: "localhost", "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model: "x", messages: [{ role: "user", content: "hi" }] }) }, at("127.0.0.1"));
    expect(chat.status).toBe(401);
    const settings = await app.request("https://localhost/api/operator/settings", { headers: { host: "localhost", authorization: `Bearer ${key}` } }, at("127.0.0.1"));
    expect(settings.status).toBe(401);
    // And the reverse: a turn key does not open the notes door (covered above).
  });
});
