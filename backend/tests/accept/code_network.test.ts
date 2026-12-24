// CODE-03 acceptance: what a person does about the sites the coding helper may reach, through the real Home routes (settings, sessions, messages, the session
// view) against a stand-in Stack that speaks the new create reply (network {policy, hosts, state}). The stand-in is a local HTTP server on a spare port, never a live Stack.
// What Home must do: send no list by default, send exactly the normalized list for an adult, never send it for a child or a teen, refuse a bad list in plain words,
// and show the list as enforced only when the Stack's create reply says so. The Stack's own egress proxy is proven by the Stack's own tests (sandboxEgressProxy, sandboxEgressService).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { __setWorkspaceRootForTests } from "@/lib/codingShare";
import { setCodingRuntime, turnFinished, __resetCodingTurnsForTests, codingQueueProvider } from "@/lib/codingTurns";
import { createStackSandbox, __resetNetworkRepliesForTests } from "@/lib/codingSandbox";
import { createStackClient } from "@/lib/stack/client";
import { NETWORK_ALLOWLIST_KEY } from "@/lib/codingNetworkAllowlist";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import type { CodingAgent } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";

/** How the stand-in Stack answers a create: `enforced` is the new reply, `old` is a Stack that predates the list (no network field), `lockless` says the list is not enforced. */
type Reply = "enforced" | "old" | "lockless";
interface Stand { url: string; creates: Array<Record<string, unknown>>; reply: Reply; stop(): void }

function standInStack(): Stand {
  const stand: Stand = { url: "", creates: [], reply: "enforced", stop: () => undefined };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/stack/v1/sandboxes/runtime") return json(200, { container_system: "running", image: "i", image_built: true, network: true, detail: "", network_policies: ["none", "hosts"] });
    if (req.method === "GET" && path.startsWith("/stack/v1/sandboxes/")) return json(404, { error: "none" });
    if (req.method === "POST" && path === "/stack/v1/sandboxes") {
      const body = await req.json() as { id: string; network_allowlist?: string[] };
      stand.creates.push(body);
      const hosts = body.network_allowlist ?? [];
      const base = { id: body.id, machine: "m", state: "running", workspace: "/w", cpus: 2, memory_gb: 4, created_at: "t", last_active_at: "t" };
      if (stand.reply === "old") return json(201, base);
      const network = hosts.length === 0 ? { policy: "none", hosts: [], state: "none" } : { policy: "hosts", hosts, state: stand.reply === "enforced" ? "enforced" : "none" };
      return json(201, { ...base, network });
    }
    if (path.endsWith("/exec")) return new Response('{"exit":0}\n', { status: 200 });
    if (path.endsWith("/snapshots")) return json(201, { id: "snap", files: 0 });
    return json(200, {});
  } });
  stand.url = `http://127.0.0.1:${server.port}`;
  stand.stop = () => { server.stop(true); };
  return stand;
}

let root = ""; let restoreQueue: () => void = () => undefined; let stand: Stand;
beforeEach(() => {
  resetDb(); __resetNetworkRepliesForTests(); __resetCodingTurnsForTests(); restoreQueue = isolateQueueProvidersForTests(); registerQueueProvider(codingQueueProvider);
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  root = mkdtempSync(join(tmpdir(), "code-03-")); __setWorkspaceRootForTests(join(root, "sessions"));
  stand = standInStack();
  const sandbox = createStackSandbox(() => createStackClient({ baseUrl: stand.url }));
  const agent: CodingAgent = { async runTurn() { return { modelId: "fake-engine", usage: { input_tokens: 0, output_tokens: 0 } }; } };
  setCodingRuntime({ agent, sandbox });
});
afterEach(() => { stand.stop(); setCodingRuntime(null); restoreQueue(); __resetCodingTurnsForTests(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true }); });

async function ownerClient() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  invalidateSessionCacheForPerson(owner.id);
  return { client, owner };
}
const setList = (client: TestClient, value: string) => client.put("/api/settings", { scope: "household", key: NETWORK_ALLOWLIST_KEY, value });
async function startSession(client: TestClient) {
  const made = await client.post("/api/code/sessions", { title: "Net", repo: { kind: "none", base_branch: "main", work_branch: "code/net" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] } });
  expect(made.status, await made.clone().text()).toBe(201);
  const { id } = await made.json() as { id: string };
  const sent = await client.post(`/api/code/sessions/${id}/messages`, { text: "hello" });
  expect(sent.status).toBe(202);
  await turnFinished(((await sent.json()) as { turn_id: string }).turn_id);
  return id;
}
type View = { network: { hosts: string[]; state: string; say: string } };
const viewOf = async (client: TestClient, id: string) => await (await client.get(`/api/code/sessions/${id}`)).json() as View;

describe("CODE-03 the sites the coding helper may reach", () => {
  test("by default the list is off: the sandbox is made with no network and no list is sent", async () => {
    const { client } = await ownerClient();
    const id = await startSession(client);
    expect(stand.creates).toHaveLength(1);
    expect(stand.creates[0]).not.toHaveProperty("network_allowlist");
    expect(stand.creates[0]!.network).toEqual({ policy: "none", hosts: [] });
    const view = await viewOf(client, id);
    expect(view.network.state).toBe("none");
    expect(view.network.hosts).toEqual([]);
    expect(view.network.say).toContain("no network");
  });

  test("a bad list is refused by the settings route in plain words and nothing is stored", async () => {
    const { client } = await ownerClient();
    const cases: Array<[string, string]> = [["*.npmjs.org", "wildcard"], ["192.0.2.7", "network address"], ["10.0.0.5", "network address"], ["nas.local", "home network"], ["pypi.org:8080", "port"], ["https://pypi.org/simple", "scheme"]];
    for (const [value, said] of cases) {
      const res = await setList(client, value);
      expect(res.status, value).toBe(400);
      const error = ((await res.json()) as { error: string }).error;
      expect(error.toLowerCase(), value).toContain(said);
    }
    expect(getHouseholdSettingValue(NETWORK_ALLOWLIST_KEY)).toBe("");
  });

  test("an adult's list is sent exactly as normalized and shown as enforced only when the Stack's create reply says so", async () => {
    const { client } = await ownerClient();
    expect((await setList(client, "PyPI.org, www.example.com\nregistry.npmjs.org\nREGISTRY.npmjs.org")).status).toBe(200);
    const id = await startSession(client);
    expect(stand.creates[0]!.network_allowlist).toEqual(["pypi.org", "www.example.com", "registry.npmjs.org"]);
    expect(stand.creates[0]!.network).toEqual({ policy: "none", hosts: [] });
    const view = await viewOf(client, id);
    expect(view.network.state).toBe("enforced");
    expect(view.network.hosts).toEqual(["pypi.org", "www.example.com", "registry.npmjs.org"]);
    expect(view.network.say).toContain("pypi.org");
  });

  test("a Stack that predates the list, or whose reply does not say enforced, is shown as not enforced, never as enforced", async () => {
    for (const reply of ["old", "lockless"] as const) {
      stand.reply = reply; stand.creates.length = 0;
      const { client } = await ownerClient();
      expect((await setList(client, "pypi.org")).status).toBe(200);
      const id = await startSession(client);
      expect(stand.creates[0]!.network_allowlist, reply).toEqual(["pypi.org"]);
      const view = await viewOf(client, id);
      expect(view.network.state, reply).toBe("not_enforced");
      expect(view.network.say.toLowerCase(), reply).toContain("not enforced");
      expect(view.network.say.toLowerCase(), reply).not.toContain("may reach only");
      resetDb(); __resetNetworkRepliesForTests(); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true);
    }
  });

  test("a child and a teen never get the list: they cannot write it, coding is refused for them, and a sandbox made for their session carries no list", async () => {
    const { client: owner } = await ownerClient();
    expect((await setList(owner, "pypi.org")).status).toBe(200);
    const sandbox = createStackSandbox(() => createStackClient({ baseUrl: stand.url }));
    for (const role of ["child", "teen"] as const) {
      const made = await owner.post("/api/people", { displayName: role === "child" ? "Rivet" : "Pippa", role, ...(role === "teen" ? { secret: "correcthorse" } : {}) });
      expect(made.status, await made.clone().text()).toBe(201);
      const { id: personId } = await made.json() as { id: string };
      const minor = new TestClient();
      const signIn = role === "teen" ? await minor.post("/api/auth/verify-secret", { personId, secret: "correcthorse" }) : await minor.post("/api/auth/select", { personId });
      expect(signIn.status, await signIn.clone().text()).toBe(200);
      invalidateSessionCacheForPerson(personId);
      const write = await setList(minor, "evil.example.com");
      expect([401, 403], role).toContain(write.status);
      expect(getHouseholdSettingValue(NETWORK_ALLOWLIST_KEY)).toBe("pypi.org");
      const refused = await minor.post("/api/code/sessions", { title: "Net", repo: { kind: "none", base_branch: "main", work_branch: "code/net" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow", network: { policy: "none", hosts: [] } });
      expect(refused.status, role).toBe(403);
      expect(((await refused.json()) as { error: string }).error.length).toBeGreaterThan(20);
      // Even a session row that exists for them (an older record) gets a machine with no list.
      const at = new Date().toISOString(); const sessionId = `csess-${role}net123`;
      db.insert(codingSessions).values({ id: sessionId, personId, title: "Old", repo: { kind: "none", base_branch: "main", work_branch: `code/${role}` }, environmentId: "cenv-default", mode: "auto_edit", state: "idle", network: { policy: "none", hosts: [] }, usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: at, lastActivityAt: at, provenance: "home", hlc: nextHlc(), updatedAt: at }).run();
      stand.creates.length = 0;
      await sandbox.start({ sessionId, environmentId: "cenv-default" });
      expect(stand.creates, role).toHaveLength(1);
      expect(stand.creates[0], role).not.toHaveProperty("network_allowlist");
    }
  });
});
