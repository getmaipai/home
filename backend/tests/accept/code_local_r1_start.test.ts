// Local coder, row R1 (start): POST /api/code/sessions makes a session in a chosen hub folder, or on a paired computer in a folder the grant allows,
// with the tier and mode given at create. A folder outside the grant, a child, a teen and an adult with coding off are refused with a plain sentence.
// Everything goes through Home's HTTP API; the Stack and the computer's helper are the only fakes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { websocket } from "hono/bun";
import { app } from "@/app";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { __resetComputersForTests, computerById, createPairingCode, pairComputer } from "@/lib/codingComputers";
import { grantAccess } from "@/lib/computerAccess";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { createStackClient } from "@/lib/stack/client";
import { createStackSandbox } from "@/lib/codingSandbox";
import { createPiAgent } from "@/lib/codingPi";
import { setCodingRuntime, turnFinished } from "@/lib/codingTurns";
import { __setWorkspaceRootForTests, codingWorkspace, setSecretScanner } from "@/lib/codingShare";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { TestClient } from "../client";
import { owner, person, startRig } from "../codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let root = ""; let home: ReturnType<typeof Bun.serve> | null = null;
const sockets: WebSocket[] = [];
beforeEach(() => { rig = startRig(); __resetComputersForTests(); __resetRateLimiterForTests(); root = mkdtempSync(join(tmpdir(), "code-local-r1-")); __setWorkspaceRootForTests(join(root, "ws")); setSecretScanner(async () => []); /* the secret scan is not under test and needs the gitleaks binary */ });
afterEach(() => { for (const s of sockets.splice(0)) s.close(); home?.stop(true); home = null; __resetComputersForTests(); rig.restore(); __setWorkspaceRootForTests(null); setSecretScanner(null); rmSync(root, { recursive: true, force: true }); });

function clientFor(who: PersonRow): TestClient {
  const token = `t-${crypto.randomUUID()}`;
  db.insert(sessions).values({ id: token, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient(); client.setCookieForTests(token); return client;
}
const hubFolder = (name: string) => ({ kind: "hub_folder" as const, path: `projects/${name}`, base_branch: "main", work_branch: "code/fix" });
const body = (over: object = {}) => ({ title: "Fix the thermostat bug", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", ...over });
const until = async (check: () => unknown, ms = 2000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(5); } };

/** A paired computer whose helper speaks protocol 2 and offers the given folders. */
async function computer(boss: PersonRow, folders: string[]) {
  const { computer_id: id, key } = pairComputer({ code: createPairingCode(boss).code, name: "Studio", platform: "macos" })!;
  home ??= Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, server) => app.fetch(req, server), websocket });
  const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": key } } as never);
  sockets.push(ws);
  const frames: Array<Record<string, unknown>> = [];
  ws.onmessage = (m) => frames.push(JSON.parse(String(m.data)));
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("refused")); });
  ws.send(JSON.stringify({ t: "hello", protocol: 2, folders }));
  await until(() => computerById(id)!.offeredFolders?.length);
  return { id, frames, row: () => computerById(id)! };
}

describe("R1: a session in a hub folder", () => {
  test("the tier and mode asked for at create are the ones stored, and the folder is the one chosen", async () => {
    const boss = owner(); const client = clientFor(boss);
    mkdirSync(join(ensureProjectsRoot(boss.id), "thermostat"), { recursive: true });
    const made = await client.post("/api/code/sessions", body({ repo: hubFolder("thermostat"), mode: "plan", tier: "standard" }));
    expect(made.status).toBe(201);
    const created = await made.json() as { id: string; tier: string; mode: string; repo: { kind: string; path: string }; state: string };
    expect(created).toMatchObject({ tier: "standard", mode: "plan", state: "idle", repo: { kind: "hub_folder", path: "projects/thermostat" } });
    // A second session with another mode proves the mode is read from the request, not defaulted.
    const second = await (await client.post("/api/code/sessions", body({ repo: hubFolder("thermostat"), mode: "ask", title: "Second" }))).json() as { mode: string };
    expect(second.mode).toBe("ask");
    // What the person reads back is what was stored.
    const view = await (await client.get(`/api/code/sessions/${created.id}`)).json() as { session: { tier: string; mode: string; repo: { path: string } } };
    expect(view.session).toMatchObject({ tier: "standard", mode: "plan", repo: { path: "projects/thermostat" } });
  });

  test("a Boost or Max request is stored as Standard, because the local coder has that level only, and the tiers route offers nothing else", async () => {
    const boss = owner(); const client = clientFor(boss);
    for (const tier of ["boost", "max"]) {
      const made = await (await client.post("/api/code/sessions", body({ tier }))).json() as { tier: string };
      expect(made.tier).toBe("standard");
    }
    const offered = await (await client.get("/api/code/sessions/tiers")).json() as { tiers: string[]; last: string };
    expect(offered).toEqual({ tiers: ["standard"], last: "standard" });
    // A switch to a level that is not offered is refused with a next step, never lowered silently.
    const id = (await (await client.post("/api/code/sessions", body())).json() as { id: string }).id;
    const res = await client.put(`/api/code/sessions/${id}/tier`, { tier: "max" });
    expect(res.status).toBe(403);
    expect((await res.json() as { error: string }).error).toBe("You cannot use that level for coding. Pick another level.");
  });

  test("the first turn works in a copy of the chosen folder: the Stack is handed that workspace, seeded with the folder's files", async () => {
    const boss = owner(); const client = clientFor(boss);
    const source = join(ensureProjectsRoot(boss.id), "thermostat"); mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "README.md"), "# Thermostat\n");
    const created = await (await client.post("/api/code/sessions", body({ repo: hubFolder("thermostat"), mode: "plan" }))).json() as { id: string };
    const posted: Array<{ path: string; body: Record<string, unknown> }> = [];
    const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname; const method = (init?.method ?? "GET").toUpperCase();
      const parsed = init?.body ? JSON.parse(String(init.body)) : {};
      if (method === "GET") return json(404, { error: "none" });
      if (path.endsWith("/exec")) { posted.push({ path, body: parsed }); return new Response(`${JSON.stringify({ stream: "stdout", text: `${JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hi" } })}\n` })}\n${JSON.stringify({ exit: 0 })}\n`, { status: 200 }); }
      if (path.endsWith("/snapshots")) return json(201, { id: "snap-1", files: 0 });
      posted.push({ path, body: parsed }); return json(201, { id: parsed.id, state: "running" });
    }) as unknown as typeof fetch;
    const sandbox = createStackSandbox(() => createStackClient({ baseUrl: "http://127.0.0.1:1", fetch: fetchFn }));
    setCodingRuntime({ agent: createPiAgent({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "k" }), sandbox });
    const sent = await client.post(`/api/code/sessions/${created.id}/messages`, { text: "look around" });
    expect(sent.status).toBe(202);
    await turnFinished((await sent.json() as { turn_id: string }).turn_id);
    const create = posted.find((p) => p.path === "/stack/v1/sandboxes")!;
    expect(create.body.workspace).toBe(codingWorkspace(boss.id, created.id));
    expect(readFileSync(join(codingWorkspace(boss.id, created.id), "README.md"), "utf8")).toBe("# Thermostat\n");
    expect(existsSync(join(source, ".git"))).toBe(false); // the person's own folder is never touched
  });

  test("a folder path that is not inside the projects folder is refused with a plain sentence", async () => {
    const client = clientFor(owner());
    const res = await client.post("/api/code/sessions", body({ repo: { kind: "hub_folder", path: "../etc", base_branch: "main", work_branch: "code/fix" } }));
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe("That folder path is not valid. Pick a folder inside your projects folder, then start the session again.");
  });
});

describe("R1: a session on a paired computer", () => {
  async function grantedAdult(offered: string[], granted: string[]) {
    const boss = owner(); const adult = person(); const pc = await computer(boss, offered);
    grantAccess(boss, pc.row(), { person_id: adult.id, level: "folders", folders: granted, approval: "ask_each" });
    return { boss, adult, pc, client: clientFor(adult) };
  }

  test("a folder the grant allows starts a session on that computer, in that folder, with the mode given", async () => {
    const { adult, pc, client } = await grantedAdult(["site"], ["site"]);
    const res = await client.post("/api/code/sessions", body({ environment_id: `computer:${pc.id}`, folder: "site", mode: "plan" }));
    expect(res.status).toBe(201);
    const made = await res.json() as { id: string; environment_id: string; mode: string; person_id: string };
    expect(made).toMatchObject({ environment_id: `cenv-${pc.id}`, mode: "plan", person_id: adult.id });
    const view = await (await client.get(`/api/code/sessions/${made.id}`)).json() as { runs_on: { computer: string } };
    expect(view.runs_on.computer).toBe("Studio");
  });

  test("a folder outside the grant is refused with a plain sentence, even when the helper offers it", async () => {
    const { client, pc } = await grantedAdult(["site", "docs"], ["site"]);
    const res = await client.post("/api/code/sessions", body({ environment_id: `computer:${pc.id}`, folder: "docs" }));
    expect(res.status).toBe(400);
    const error = (await res.json() as { error: string }).error;
    expect(error).toBe("Pick a folder that the computer allows. Make sure it is connected, then start the session again.");
    expect(error).not.toMatch(/\/|docs/);
  });

  test("a person with no grant on that computer is told so and what to do", async () => {
    const boss = owner(); const pc = await computer(boss, ["site"]); const stranger = person();
    const res = await clientFor(stranger).post("/api/code/sessions", body({ environment_id: `computer:${pc.id}`, folder: "site" }));
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe("You have no access to that computer. Ask an admin to give it to you, then start the session again.");
  });
});

describe("R1: who the server refuses", () => {
  const refused = async (who: PersonRow, expected: string) => {
    const res = await clientFor(who).post("/api/code/sessions", body());
    expect(res.status).toBe(403);
    expect((await res.json() as { error: string }).error).toBe(expected);
  };
  test("a child is refused", async () => { await refused(person("child"), "Coding is not allowed for you. Ask an admin to check your Coding access in Settings."); });
  test("a teen is refused", async () => { await refused(person("teen"), "Coding is not allowed for you. Ask an admin to check your Coding access in Settings."); });
  test("an adult is refused when the household has Coding off for adults", async () => {
    setHouseholdSettingValue("coding.adults_by_default", false);
    await refused(person("adult"), "Coding is not allowed for you. Ask an admin to check your Coding access in Settings.");
  });
  test("every adult is refused with the household's own line when Coding is off", async () => {
    setHouseholdSettingValue("coding.enabled", false);
    await refused(person("adult"), "Coding is turned off for this household. Ask an admin to turn it on in Settings, AI and media, Coding.");
  });
  test("a refused person has no session afterwards and cannot send into someone else's", async () => {
    const boss = owner(); const made = await (await clientFor(boss).post("/api/code/sessions", body())).json() as { id: string };
    const kid = person("child");
    expect((await clientFor(kid).post(`/api/code/sessions/${made.id}/messages`, { text: "hello" })).status).toBe(403);
    expect((await clientFor(kid).get("/api/code/sessions")).status).toBe(403);
  });
});
