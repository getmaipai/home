// The four "Apply to folder" routes over HTTP: plan, apply, undo, plus the not-found and device-token refusals. The rig is the one tests/codingApplySession.test.ts
// uses (a projects folder, a session seeded from it); sign-in follows tests/codingTerminalRoute.test.ts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { seedWorkspaceForSession } from "@/lib/codingImport";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { codingWorkspace } from "@/lib/codingShare";
import { hashSessionToken } from "@/lib/session";
import { createCodingSession } from "@/lib/codingSessions";
import { owner, settled, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

let rigRun: ReturnType<typeof startRig>; let root = ""; let cookie = ""; let marlow: PersonRow;
beforeEach(async () => {
  rigRun = startRig();
  root = mkdtempSync(join(tmpdir(), "code-apply-route-"));
  const res = await app.request("https://localhost/api/auth/setup", { method: "POST", headers: { host: "localhost", "content-type": "application/json" }, body: JSON.stringify({ displayName: "Marlow", secret: "1234" }) }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
  cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  marlow = db.select().from(people).where(eq(people.displayName, "Marlow")).get()!;
});
afterEach(() => { rigRun.restore(); rmSync(root, { recursive: true, force: true }); });

const read = (at: string): string => readFileSync(at, "utf8");
const write = (at: string, body: string): void => { mkdirSync(join(at, ".."), { recursive: true }); writeFileSync(at, body); };
const ask = (path: string, init: { method?: string; headers?: Record<string, string> } = {}) =>
  app.request(`https://localhost/api/code/sessions${path}`, { method: init.method ?? "GET", headers: { host: "localhost", cookie, ...init.headers } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });

/** A person's folder in their projects folder, plus a session seeded from it. */
async function rig(person: PersonRow, name = "thermostat"): Promise<{ sessionId: string; source: string; workspace: string }> {
  const source = join(ensureProjectsRoot(person.id), name);
  write(join(source, "README.md"), "# Thermostat\n");
  write(join(source, "firmware", "main.c"), "int main(void) { return 0; }\n");
  const session = createCodingSession(person, { title: "Thermostat", repo: { kind: "hub_folder", path: `projects/${name}`, base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12" });
  const seeded = await seedWorkspaceForSession(person.id, session.id);
  expect(seeded.ok).toBe(true);
  await settled();
  return { sessionId: session.id, source, workspace: codingWorkspace(person.id, session.id) };
}

describe("the apply routes over HTTP", () => {
  test("plan then apply writes the file, and the plan says an apply ran behind it", async () => {
    const { sessionId, source, workspace } = await rig(marlow);
    const planned = await (await ask(`/${sessionId}/apply`)).json() as { added: string[]; modified: string[]; deleted: string[]; applied: boolean };
    expect(planned).toEqual({ added: [], modified: [], deleted: [], applied: false });
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    write(join(workspace, "docs", "build.md"), "Run make.\n");
    rmSync(join(workspace, "firmware", "main.c"));
    const applied = await ask(`/${sessionId}/apply`, { method: "POST" });
    expect(applied.status).toBe(200);
    expect(await applied.json()).toEqual({ added: ["docs/build.md"], modified: ["README.md"], deleted: ["firmware/main.c"], applied: true });
    expect(read(join(source, "README.md"))).toBe("# Thermostat\nBuilt with make.\n");
    expect(read(join(source, "docs", "build.md"))).toBe("Run make.\n");
    expect(existsSync(join(source, "firmware", "main.c"))).toBe(false);
    expect((await (await ask(`/${sessionId}/apply`)).json() as { applied: boolean }).applied).toBe(true);
  });

  test("undo puts the folder back the way it was", async () => {
    const { sessionId, source, workspace } = await rig(marlow);
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    rmSync(join(workspace, "firmware", "main.c"));
    expect((await ask(`/${sessionId}/apply`, { method: "POST" })).status).toBe(200);
    expect(read(join(source, "README.md"))).toBe("# Thermostat\nBuilt with make.\n");
    const undone = await ask(`/${sessionId}/apply/undo`, { method: "POST" });
    expect(undone.status).toBe(200);
    expect(await undone.json()).toEqual({ ok: true });
    expect(read(join(source, "README.md"))).toBe("# Thermostat\n");
    expect(read(join(source, "firmware", "main.c"))).toBe("int main(void) { return 0; }\n");
    expect(existsSync(join(workspace, "docs"))).toBe(false);
  });

  test("a changed original answers 409 with the file that caused it", async () => {
    const { sessionId, source, workspace } = await rig(marlow);
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    write(join(source, "README.md"), "# Thermostat\nRewritten by hand.\n");
    const refused = await ask(`/${sessionId}/apply`, { method: "POST" });
    expect(refused.status).toBe(409);
    const body = await refused.json() as { error: string; files: string[] };
    expect(body.files).toEqual(["README.md"]);
    expect(body.error.length).toBeGreaterThan(0);
    expect(read(join(source, "README.md"))).toBe("# Thermostat\nRewritten by hand.\n");
    expect(existsSync(join(source, "docs"))).toBe(false);
  });

  test("another person's session and an unknown id are both a plain not-found", async () => {
    const willow = owner();
    const theirs = await rig(willow, "kettle");
    expect((await ask(`/${theirs.sessionId}/apply`)).status).toBe(404);
    expect((await ask(`/${theirs.sessionId}/apply`, { method: "POST" })).status).toBe(404);
    expect((await ask("/csess-abcdef/apply")).status).toBe(404);
  });

  test("a paired device's session is refused the two POSTs and told to use the app", async () => {
    const { sessionId, workspace } = await rig(marlow);
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    const { deviceId } = issueDeviceToken(marlow.id, "tv", "Living room TV");
    db.update(sessions).set({ deviceId }).where(eq(sessions.tokenHash, hashSessionToken(cookie.split("=")[1]!))).run();
    const applied = await ask(`/${sessionId}/apply`, { method: "POST" });
    expect(applied.status).toBe(403);
    expect(((await applied.json()) as { error: string }).error).toContain("app");
    const undone = await ask(`/${sessionId}/apply/undo`, { method: "POST" });
    expect(undone.status).toBe(403);
  });
});