// H1 of docs/plans/hub-folder-picker-safety-2026-12-16.md over HTTP: GET /api/code/import/browse (rule 10) and the coding grant as the only gate
// (rules 1, 2). The rig and TestClient are the ones tests/codingSessionsRoutes.test.ts uses.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import crypto from "node:crypto";
import { join } from "node:path";
import { db } from "@/db";
import { grants, people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { nextHlc } from "@/lib/hlc";
import { invalidatePass } from "@/lib/filter/pass";
import { setHouseholdSettingValue } from "@/lib/settings";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { codingWorkspaceRoot } from "@/lib/codingShare";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { TestClient } from "./client";
import { startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
beforeEach(async () => {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});
afterEach(() => rig.restore());

type BrowseBody = { host_id: string; path: string; folders: { name: string; has_git: boolean }[] };
const browse = (path?: string) => client.get(path === undefined ? "/api/code/import/browse" : `/api/code/import/browse?path=${encodeURIComponent(path)}`);

describe("the import browse route", () => {
  test("browse_takes_relative_only", async () => {
    const root = ensureProjectsRoot(actor.id);
    mkdirSync(join(root, "thermostat"), { recursive: true });
    mkdirSync(join(root, "thermostat", "firmware"), { recursive: true });
    mkdirSync(join(root, ".hidden"), { recursive: true });
    writeFileSync(join(root, "notes.txt"), "a file, never listed");
    writeFileSync(join(root, "thermostat", ".gitignore"), "");
    mkdirSync(join(root, "thermostat", ".git"), { recursive: true });
    // a link component: browsing through it is refused, and it is absent from the listing
    symlinkSync(join(root, "thermostat"), join(root, "alias"));
    // a second person's folder outside projects, reachable by an absolute path only
    const elsewhere = join(codingWorkspaceRoot(), "person-nova000009");
    mkdirSync(elsewhere, { recursive: true });

    const ok = await browse("");
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as BrowseBody;
    expect(body.host_id).toBe("hub");
    expect(body.path).toBe("");
    expect(body.folders.map((f) => f.name)).toEqual(["thermostat"]); // dot folders and links are absent, files never appear
    expect(body.folders[0]!.has_git).toBe(true);
    const text = JSON.stringify(body);
    expect(text.includes(codingWorkspaceRoot())).toBe(false); // no host path in the response
    expect(text.includes("notes.txt")).toBe(false); // no file name in the response

    const nested = (await (await browse("thermostat")).json()) as BrowseBody;
    expect(nested.path).toBe("thermostat");
    expect(nested.folders.map((f) => f.name)).toEqual(["firmware"]);

    // absolute path, "..", NUL, backslash, an encoded ".." and a link component are all refused
    const refused = [
      await browse(elsewhere),            // absolute path
      await browse("../keys"),            // ..
      await browse("a\0b"),               // NUL
      await browse("a\\b"),               // backslash
      await client.get("/api/code/import/browse?path=%2E%2E/etc"), // an URL-encoded ".." arrives decoded and is refused
      await browse("alias"),              // a symlink component
    ];
    for (const res of refused) expect([400, 403]).toContain(res.status);
    for (const res of refused) {
      const raw = await res.text();
      expect(raw.includes(codingWorkspaceRoot())).toBe(false);
      expect(raw.includes("notes.txt")).toBe(false);
    }
  });

  test("access_follows_coding_grant", async () => {
    ensureProjectsRoot(actor.id);
    mkdirSync(join(ensureProjectsRoot(actor.id), "thermostat"), { recursive: true });

    // a guest gets the household's admission sentence
    db.update(people).set({ role: "guest" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id); invalidatePass(actor.id);
    const guest = await browse("");
    expect(guest.status).toBe(403);
    expect(((await guest.json()) as { error: string }).error).toContain("Coding is not allowed for you");

    // an ungranted minor gets the same sentence
    db.update(people).set({ role: "teen" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id); invalidatePass(actor.id);
    const minor = await browse("");
    expect(minor.status).toBe(403);
    expect(((await minor.json()) as { error: string }).error).toContain("Coding is not allowed for you");

    // a person with Coding off gets the household's switch sentence
    setHouseholdSettingValue("coding.enabled", false);
    const off = await browse("");
    expect(off.status).toBe(403);
    expect(((await off.json()) as { error: string }).error).toContain("turned off for this household");
    setHouseholdSettingValue("coding.enabled", true);

    // a granted teen gets the same listing shape as an adult
    db.insert(grants).values({ id: `grant-${crypto.randomBytes(6).toString("hex")}`, person: actor.id, action: "use:code", effect: "allow", grantedByPersonId: actor.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: nextHlc() }).run();
    invalidatePass(actor.id);
    const teen = (await (await browse("")).json()) as BrowseBody;
    expect(teen.host_id).toBe("hub");
    expect(teen.path).toBe("");
    expect(teen.folders.map((f) => f.name)).toEqual(["thermostat"]);
    expect(typeof teen.folders[0]!.has_git).toBe("boolean");
  });
});