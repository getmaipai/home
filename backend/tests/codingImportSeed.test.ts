// H2 of docs/plans/hub-folder-picker-safety-2026-12-16.md: the session record for a hub folder (rule 17) and the workspace seeded before the sandbox
// starts (rules 15, 16). The rig is the one tests/codingSessionsRoutes.test.ts uses.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tar from "tar";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { createStackClient } from "@/lib/stack/client";
import { createStackSandbox } from "@/lib/codingSandbox";
import { codingWorkspace, codingWorkspaceRoot } from "@/lib/codingShare";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { createCodingSession } from "@/lib/codingSessions";
import { seedWorkspaceForSession, setImportScanner } from "@/lib/codingImport";
import { GITLEAKS_MISSING_LINE, createGitleaksScanner } from "@/lib/codingGitleaks";
import { listCodingMessages } from "@/lib/codingTranscript";
import { TestClient } from "./client";
import { ENV, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let root = "";
beforeEach(async () => {
  rig = startRig(); client = new TestClient(); root = mkdtempSync(join(tmpdir(), "code-seed-"));
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
});
afterEach(() => { rig.restore(); rmSync(root, { recursive: true, force: true }); });

const actor = () => db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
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
const sourceFolder = async (name: string): Promise<string> => {
  const src = join(root, name);
  mkdirSync(join(src, "firmware"), { recursive: true });
  writeFileSync(join(src, "README.md"), "# Thermostat\n");
  writeFileSync(join(src, "firmware", "main.c"), "int main(void) { return 0; }\n");
  return src;
};

describe("the session record for a hub folder", () => {
  test("session_record_carries_projects_path", async () => {
    const sage = actor();
    const made = await client.post("/api/code/sessions", { title: "Thermostat", repo: { kind: "hub_folder", path: "projects/thermostat", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV });
    expect(made.status).toBe(201);
    const session = (await made.json()) as { id: string; repo: { kind: string; path?: string } };
    expect(session.repo.kind).toBe("hub_folder");
    expect(session.repo.path).toBe("projects/thermostat");
    const row = db.select().from(codingSessions).where(eq(codingSessions.id, session.id)).get()!;
    expect((row.repo as { path: string }).path).toBe("projects/thermostat");
    expect(String((row.repo as { path: string }).path).startsWith("/")).toBe(false);

    // anything that is not `projects/<relative>` is bad input
    for (const path of ["/abs/path", "other/x", "projects/../keys", ""]) {
      const bad = await client.post("/api/code/sessions", { title: "Bad", repo: { kind: "hub_folder", path, base_branch: "main", work_branch: "code/fix" }, environment_id: ENV });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error.length).toBeGreaterThan(0);
    }

    // a nested relative path is stored as it is
    const nested = await client.post("/api/code/sessions", { title: "Nested", repo: { kind: "hub_folder", path: "projects/thermostat/firmware", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV });
    expect(nested.status).toBe(201);
    expect((((await nested.json()) as { repo: { path: string } }).repo.path)).toBe("projects/thermostat/firmware");
    expect(sage.id).toBeTruthy();
  });
});

describe("seeding the workspace before the sandbox starts", () => {
  test("the copy is in place before the machine is created", async () => {
    const sage = owner();
    const projects = ensureProjectsRoot(sage.id);
    const src = await sourceFolder("source");
    mkdirSync(join(projects, "thermostat"), { recursive: true });
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const from = join(src, entry.name);
      const to = join(projects, "thermostat", entry.name);
      if (entry.isDirectory()) {
        mkdirSync(to, { recursive: true });
        for (const child of readdirSync(from)) writeFileSync(join(to, child), readFileSync(join(from, child)));
      } else writeFileSync(to, readFileSync(from));
    }
    const session = createCodingSession(sage, { title: "Thermostat", repo: { kind: "hub_folder", path: "projects/thermostat", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV });
    const workspace = codingWorkspace(sage.id, session.id);
    expect(existsSync(workspace)).toBe(false);

    const machines: unknown[] = [];
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && new URL(url).pathname === "/stack/v1/sandboxes") {
        // at create time the copy must already be there: the sandbox mounts this very folder
        machines.push({ files: existsSync(workspace) ? rels(workspace) : [], manifest: existsSync(join(codingWorkspaceRoot(), sage.id, session.id, "manifest.json")) });
        return json(201, { id: new URL(url).pathname.split("/").pop(), state: "running" });
      }
      if (method === "GET") return json(404, { error: "none" });
      return json(200, { ok: true });
    }) as unknown as typeof fetch;
    const sandbox = createStackSandbox(() => createStackClient({ baseUrl: "http://127.0.0.1:1", fetch: fetchFn }));
    await sandbox.start({ sessionId: session.id, environmentId: ENV });

    expect(machines.length).toBe(1);
    const seen = machines[0] as { files: string[]; manifest: boolean };
    // the baseline commit lives in .git beside the copy; the person sees the copy
    expect(seen.files.filter((f) => !f.startsWith(".git/"))).toEqual(["README.md", "firmware/main.c"]);
    expect(seen.manifest).toBe(true);
    const manifest = JSON.parse(readFileSync(join(codingWorkspaceRoot(), sage.id, session.id, "manifest.json"), "utf8")) as { files: { relative: string }[] };
    expect(manifest.files.map((f) => f.relative).sort()).toEqual(["README.md", "firmware/main.c"]);
    expect((await gitHead(workspace)).trim()).toBe("code/fix");

    // a session whose folder is gone seeds nothing and says so in one sentence
    const missing = createCodingSession(sage, { title: "Gone", repo: { kind: "hub_folder", path: "projects/nothing-here", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV });
    const result = await seedWorkspaceForSession(sage.id, missing.id);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("not there");
    await settled();
  });

  test("a repository session seeds nothing", async () => {
    const sage = owner();
    const session = createCodingSession(sage, { title: "Plain", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV });
    const result = await seedWorkspaceForSession(sage.id, session.id);
    expect(result.ok).toBe(true);
    expect(result.seeded).toBe(false);
  });
});

async function gitHead(dir: string): Promise<string> {
  const proc = Bun.spawn(["git", "symbolic-ref", "--short", "HEAD"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
  const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return out;
}
describe("a hub folder session on a hub without the secret check tool", () => {
  test("is refused with the plain sentence as a notice in the session, and nothing is left in the workspace", async () => {
    const sage = owner();
    const source = join(ensureProjectsRoot(sage.id), "thermostat");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "README.md"), "# Thermostat\n");
    const session = createCodingSession(sage, { title: "Thermostat", repo: { kind: "hub_folder", path: "projects/thermostat", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12" });
    setImportScanner(createGitleaksScanner(async () => "missing"));
    try {
      await expect(seedWorkspaceForSession(sage.id, session.id)).rejects.toThrow(GITLEAKS_MISSING_LINE);
    } finally { setImportScanner(null); }
    const notices = listCodingMessages(sage.id, session.id).flatMap((m) => m.parts).filter((part) => (part as { type: string }).type === "notice");
    expect(JSON.stringify(notices)).toContain(GITLEAKS_MISSING_LINE);
    expect(existsSync(codingWorkspace(sage.id, session.id))).toBe(false);
  });
});
