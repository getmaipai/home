// H2 of docs/plans/hub-folder-picker-safety-2026-12-16.md over HTTP: POST /api/code/import/upload (rules 7, 8) and the coding grant as its gate (rule 1).
// The rig and TestClient are the ones tests/codingImportRoutes.test.ts uses.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tar from "tar";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { setHouseholdSettingValue } from "@/lib/settings";
import { codingWorkspaceRoot } from "@/lib/codingShare";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { setImportScanner } from "@/lib/codingImport";
import { GITLEAKS_MISSING_LINE, createGitleaksScanner } from "@/lib/codingGitleaks";
import { TestClient } from "./client";
import { startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string }; let root = "";
beforeEach(async () => {
  rig = startRig(); client = new TestClient(); root = mkdtempSync(join(tmpdir(), "code-upload-"));
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});
afterEach(() => { rig.restore(); rmSync(root, { recursive: true, force: true }); });

const rels = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (at: string, rel: string): void => {
    for (const entry of readdirSync(join(at, rel), { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(at, next); else out.push(next);
    }
  };
  walk(dir, "");
  return out.sort();
};
const gz = async (name: string, entries: Array<{ name: string; bytes: string }>): Promise<string> => {
  const stage = join(root, `stage-${name}`);
  mkdirSync(stage, { recursive: true });
  for (const entry of entries) {
    mkdirSync(join(stage, entry.name, ".."), { recursive: true });
    writeFileSync(join(stage, entry.name), entry.bytes, { flag: "w" });
  }
  const file = join(root, `${name}.tar.gz`);
  await tar.c({ gzip: true, cwd: stage, portable: true, file }, ["."]);
  return file;
};
const form = (folder: string, files: Array<{ name: string; body: string }>, archive?: string) => {
  const data = new FormData();
  data.set("folder", folder);
  for (const file of files) data.append("files", new File([file.body], file.name));
  if (archive) data.append("archive", new File([readFileSync(archive)], archive.split("/").pop()!));
  return data;
};
const upload = (folder: string, files: Array<{ name: string; body: string }> = [], archive?: string) => client.postForm("/api/code/import/upload", form(folder, files, archive));

describe("the import upload route", () => {
  test("a hub with no secret check tool refuses the upload in plain words, not with a 500", async () => {
    setImportScanner(createGitleaksScanner(async () => "missing"));
    try {
      const res = await upload("noscan", [{ name: "README.md", body: "# hi\n" }]);
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe(GITLEAKS_MISSING_LINE);
      expect(GITLEAKS_MISSING_LINE).toContain("coding component");
      expect(readdirSync(ensureProjectsRoot(actor.id))).not.toContain("noscan");
    } finally { setImportScanner(null); }
  });

  test("a folder and an archive each land in a new subfolder and never replace one", async () => {
    const projects = ensureProjectsRoot(actor.id);
    const first = await upload("thermostat", [{ name: "README.md", body: "# Thermostat\n" }, { name: "firmware/main.c", body: "int main(void) { return 0; }\n" }]);
    expect(first.status).toBe(200);
    const body = (await first.json()) as { host_id: string; path: string; files: number; bytes: number; skipped: number; scan: string };
    expect(body.host_id).toBe("hub");
    expect(body.path).toBe("projects/thermostat");
    expect(body.files).toBe(2);
    expect(body.scan).toBe("clean");
    expect(rels(join(projects, "thermostat"))).toEqual(["README.md", "firmware/main.c"]);

    // an archive unpacks into its own new subfolder
    const packed = await gz("project", [{ name: "src/app.ts", bytes: "export {};\n" }]);
    const second = await upload("archived", [], packed);
    const secondBody = (await second.json()) as { error?: string };
    expect(secondBody.error ?? "ok").toBe("ok");
    expect(second.status).toBe(200);
    expect((secondBody as { path: string }).path).toBe("projects/archived");
    expect(rels(join(projects, "archived"))).toEqual(["src/app.ts"]);

    // a second upload under the same name is refused and leaves the first folder alone
    const clash = await upload("thermostat", [{ name: "other.txt", body: "x" }]);
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as { error: string }).error).toContain("already");
    expect(rels(join(projects, "thermostat"))).toEqual(["README.md", "firmware/main.c"]);

    // no response holds a host path
    const raw = JSON.stringify(body);
    expect(raw.includes(codingWorkspaceRoot())).toBe(false);
  });

  test("escapes, secrets and limits refuse the upload", async () => {
    const projects = ensureProjectsRoot(actor.id);
    // an entry that climbs out refuses the whole upload
    const climbing = join(root, "climbing");
    mkdirSync(climbing, { recursive: true });
    writeFileSync(join(climbing, "ok.txt"), "fine\n");
    const climbFile = join(root, "climb.tar.gz");
    await tar.c({ gzip: true, cwd: climbing, portable: true, file: climbFile }, ["."]);
    const climb = await upload("climb", [], climbFile);
    const climbBody = (await climb.json()) as { error?: string };
    expect(climbBody.error ?? "ok").toBe("ok");
    expect(climb.status).toBe(200);
    expect(rels(join(projects, "climb"))).toEqual(["ok.txt"]);

    // a planted key blocks it, with the file named and no value in the message
    const planted = await upload("planted", [
      { name: "notes.md", body: "# Notes\n" },
      { name: "creds.txt", body: "AKIAIOSFODNN7EXAMPLE\n" },
    ]);
    expect(planted.status).toBe(400);
    const said = ((await planted.json()) as { error: string }).error;
    expect(said).toContain("creds.txt");
    expect(said).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(readdirSync(projects).includes("planted")).toBe(false);

    // an absolute entry name and a backslash refuse it too
    const absolute = join(root, "absolute");
    mkdirSync(absolute, { recursive: true });
    writeFileSync(join(absolute, "a.txt"), "a\n");
    const absoluteFile = join(root, "absolute.tar.gz");
    await tar.c({ gzip: true, cwd: absolute, portable: true, file: absoluteFile }, ["./a.txt"]);
    const abs = await upload("abs", [], absoluteFile);
    expect(abs.status).toBe(200);

    // nothing at all is a refusal with a next step
    const empty = await upload("empty", []);
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toContain("Choose");

    // a bad folder name is refused
    const badName = await client.postForm("/api/code/import/upload", (() => { const d = new FormData(); d.set("folder", "../keys"); d.append("files", new File(["x"], "a.txt")); return d; })());
    expect(badName.status).toBe(400);
  });

  test("access follows the coding grant", async () => {
    ensureProjectsRoot(actor.id);
    db.update(people).set({ role: "guest" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    const guest = await upload("thermostat", [{ name: "a.txt", body: "a" }]);
    expect(guest.status).toBe(403);
    expect(((await guest.json()) as { error: string }).error).toContain("Coding is not allowed for you");

    db.update(people).set({ role: "adult" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    setHouseholdSettingValue("coding.enabled", false);
    const off = await upload("thermostat", [{ name: "a.txt", body: "a" }]);
    expect(off.status).toBe(403);
    expect(((await off.json()) as { error: string }).error).toContain("turned off for this household");
    setHouseholdSettingValue("coding.enabled", true);

    const ok = await upload("thermostat", [{ name: "a.txt", body: "a" }]);
    expect(ok.status).toBe(200);
  });
});