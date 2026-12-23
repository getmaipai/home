// CODE-03: the household's list of sites the coding helper may reach. Default empty means no network. The list is validated, audited, never given to a
// child or teen session, carried to the Stack as `network_allowlist`, and never claimed as enforced unless the Stack says it can.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { codingSessions, settingsChanges, settingsValues } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { createStackClient } from "@/lib/stack/client";
import { createStackSandbox } from "@/lib/codingSandbox";
import { createCodingSession } from "@/lib/codingSessions";
import { __setWorkspaceRootForTests } from "@/lib/codingShare";
import { codeReady, type CodeReadyDeps, type RuntimeReading } from "@/lib/codeReady";
import { allowedHostsForPerson, codeModeWarning, MAX_ALLOWED_HOSTS, NETWORK_ALLOWLIST_KEY, networkAllowlistReading, parseNetworkAllowlist, DEFAULT_MODE_WARNING } from "@/lib/codingNetworkAllowlist";
import { __resetSettingsCacheForTests, getHouseholdSettingValue, setHouseholdSettingValue, setValue } from "@/lib/settings";
import { directionFor } from "@/settings/safetyRelevantKeys";
import { input, owner, person, startRig } from "./codingRig";

const ok = (raw: string) => { const r = parseNetworkAllowlist(raw); if (!r.ok) throw new Error(r.error); return r.hosts; };

describe("host validation", () => {
  const good: Array<[string, string[]]> = [
    ["registry.npmjs.org", ["registry.npmjs.org"]],
    ["PyPI.org", ["pypi.org"]],
    ["pypi.org, files.pythonhosted.org", ["pypi.org", "files.pythonhosted.org"]],
    ["pypi.org\nfiles.pythonhosted.org\n", ["pypi.org", "files.pythonhosted.org"]],
    ["pypi.org pypi.org", ["pypi.org"]],
    ["xn--bcher-kva.example", ["xn--bcher-kva.example"]],
    ["a-b.example.com", ["a-b.example.com"]],
    ["", []],
    ["  \n ,  ", []],
  ];
  for (const [raw, want] of good) test(`accepts ${JSON.stringify(raw)}`, () => expect(ok(raw)).toEqual(want));

  const bad: Array<[string, string]> = [
    ["*.npmjs.org", "wildcard"],
    ["npmjs.*", "wildcard"],
    ["192.0.2.5", "address"],
    ["10.0.0.1", "address"],
    ["[::1]", "address"],
    ["::1", "address"],
    ["2001:db8::1", "address"],
    ["localhost", "name"],
    ["intranet", "name"],
    ["nas.local", "home network"],
    ["router.lan", "home network"],
    ["printer.home.arpa", "home network"],
    ["db.internal", "home network"],
    ["app.localhost", "home network"],
    ["https://pypi.org", "host name"],
    ["pypi.org/simple", "host name"],
    ["pypi.org:443", "host name"],
    ["user@pypi.org", "host name"],
    ["pypi.org.", "host name"],
    ["-bad.example.com", "host name"],
    ["bad-.example.com", "host name"],
    ["a..example.com", "host name"],
    ["under_score.example.com", "host name"],
    ["bücher.example", "host name"],
    [`${"a".repeat(64)}.example.com`, "host name"],
    [`${"a.".repeat(130)}com`, "host name"],
    ["example.123", "host name"],
  ];
  for (const [raw, said] of bad) test(`refuses ${JSON.stringify(raw.slice(0, 30))}`, () => {
    const r = parseNetworkAllowlist(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.error.toLowerCase()).toContain(said); expect(r.error.length).toBeLessThan(260); }
  });

  test("a non-string is refused", () => { expect(parseNetworkAllowlist(5).ok).toBe(false); expect(parseNetworkAllowlist(null).ok).toBe(false); });
  test("20 hosts fit, 21 do not, and duplicates count once", () => {
    const hosts = (n: number) => Array.from({ length: n }, (_, i) => `h${i}.example.com`);
    expect(MAX_ALLOWED_HOSTS).toBe(20);
    expect(ok(hosts(20).join("\n"))).toHaveLength(20);
    const over = parseNetworkAllowlist(hosts(21).join("\n"));
    expect(over.ok).toBe(false); if (!over.ok) expect(over.error).toContain("20");
    expect(ok([...hosts(20), ...hosts(20)].join(","))).toHaveLength(20);
  });
});

let root = ""; let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); root = mkdtempSync(join(tmpdir(), "code-net-")); __setWorkspaceRootForTests(root); });
afterEach(() => { rig.restore(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true }); });

describe("the setting", () => {
  test("the default is empty, which means no network for anyone", () => {
    expect(getHouseholdSettingValue(NETWORK_ALLOWLIST_KEY)).toBe("");
    expect(allowedHostsForPerson(person("adult"))).toEqual([]);
    expect(allowedHostsForPerson(person("owner"))).toEqual([]);
  });
  test("a bad list is refused at write with a plain sentence, and nothing is stored", () => {
    const a = owner();
    const r = setValue(a, "household", NETWORK_ALLOWLIST_KEY, "*.npmjs.org");
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.status).toBe(400); expect(r.error).toContain("wildcard"); }
    expect(getHouseholdSettingValue(NETWORK_ALLOWLIST_KEY)).toBe("");
  });
  test("a good list is stored and an adult gets it", () => {
    const a = owner();
    expect(setValue(a, "household", NETWORK_ALLOWLIST_KEY, "pypi.org, registry.npmjs.org").ok).toBe(true);
    expect(allowedHostsForPerson(a)).toEqual(["pypi.org", "registry.npmjs.org"]);
    expect(allowedHostsForPerson(person("adult"))).toEqual(["pypi.org", "registry.npmjs.org"]);
  });
  test("a child or a teen never gets the list", () => {
    setHouseholdSettingValue(NETWORK_ALLOWLIST_KEY, "pypi.org");
    expect(allowedHostsForPerson(person("child"))).toEqual([]);
    expect(allowedHostsForPerson(person("teen"))).toEqual([]);
  });
  test("a stored value that is no longer valid is treated as empty, never as a guess", () => {
    setHouseholdSettingValue(NETWORK_ALLOWLIST_KEY, "pypi.org");
    db.update(settingsValues).set({ value: JSON.stringify("*.evil.example") }).where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, NETWORK_ALLOWLIST_KEY))).run();
    __resetSettingsCacheForTests();
    expect(allowedHostsForPerson(person("adult"))).toEqual([]);
  });
  test("a change by an admin is audited by role only, and adding sites widens", () => {
    const a = owner();
    setValue(a, "household", NETWORK_ALLOWLIST_KEY, "pypi.org");
    setValue(a, "household", NETWORK_ALLOWLIST_KEY, "");
    const rows = db.select().from(settingsChanges).all().filter((r) => r.key === NETWORK_ALLOWLIST_KEY);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.direction).sort()).toEqual(["narrows", "widens"]);
    expect(rows.every((r) => r.scope === "household" && r.actorRole === "owner")).toBe(true);
    expect(directionFor(NETWORK_ALLOWLIST_KEY, "a.example.com", "a.example.com, b.example.com")).toBe("widens");
  });
  test("a refused write leaves no audit row", () => {
    setValue(owner(), "household", NETWORK_ALLOWLIST_KEY, "192.0.2.5");
    expect(db.select().from(settingsChanges).all().filter((r) => r.key === NETWORK_ALLOWLIST_KEY)).toHaveLength(0);
  });
});

describe("the request to the Stack", () => {
  function fakeStack() {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname; const method = (init?.method ?? "GET").toUpperCase();
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (method === "GET") return json(404, { error: "none" });
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>; bodies.push(body);
      return path === "/stack/v1/sandboxes" ? json(201, { id: body.id, state: "running" }) : json(404, { error: "no" });
    }) as unknown as typeof fetch;
    return { fetchFn, bodies };
  }
  const start = async (stack: ReturnType<typeof fakeStack>, id: string) => createStackSandbox(() => createStackClient({ baseUrl: "http://127.0.0.1:1", fetch: stack.fetchFn })).start({ sessionId: id, environmentId: "x" });

  test("with the list empty the request has no network_allowlist field and the policy stays none", async () => {
    const stack = fakeStack(); const a = owner(); const s = createCodingSession(a, input());
    await start(stack, s.id);
    expect(stack.bodies[0]).not.toHaveProperty("network_allowlist");
    expect(stack.bodies[0]!.network).toEqual({ policy: "none", hosts: [] });
  });
  test("with a list an adult's request carries it, and the policy field still says none", async () => {
    setHouseholdSettingValue(NETWORK_ALLOWLIST_KEY, "pypi.org\nregistry.npmjs.org");
    const stack = fakeStack(); const a = owner(); const s = createCodingSession(a, input());
    await start(stack, s.id);
    expect(stack.bodies[0]!.network_allowlist).toEqual(["pypi.org", "registry.npmjs.org"]);
    expect(stack.bodies[0]!.network).toEqual({ policy: "none", hosts: [] });
  });
  test("a teen's request never carries the list", async () => {
    setHouseholdSettingValue(NETWORK_ALLOWLIST_KEY, "pypi.org");
    const stack = fakeStack(); const t = person("teen");
    const s = createCodingSession(owner(), input());
    db.update(codingSessions).set({ personId: t.id }).where(eq(codingSessions.id, s.id)).run();
    await start(stack, s.id);
    expect(stack.bodies[0]).not.toHaveProperty("network_allowlist");
  });
});

describe("what the Stack says", () => {
  const rt = (over: Partial<Extract<RuntimeReading, { kind: "ok" }>> = {}): RuntimeReading => ({ kind: "ok", container_system: "running", image: "i", image_built: true, network: true, detail: "", ...over });
  const hosts = ["pypi.org"];
  test("no hosts means no network, whatever the Stack says", () => {
    expect(networkAllowlistReading([], rt({ network_policies: ["none", "hosts"] })).state).toBe("none");
  });
  test("the Stack that lists hosts as a policy is enforcing", () => {
    expect(networkAllowlistReading(hosts, rt({ network_policies: ["none", "hosts"] })).state).toBe("enforced");
  });
  test("the Stack that serves none only, or says nothing, is not enforcing and the label says so", () => {
    for (const runtime of [rt({ network_policies: ["none"] }), rt(), { kind: "old_engine" } as RuntimeReading]) {
      const r = networkAllowlistReading(hosts, runtime);
      expect(r.state).toBe("not_enforced");
      expect(r.say).toContain("Not enforced yet by this engine");
      expect(r.say.toLowerCase()).not.toContain("may reach only");
    }
  });
  test("an engine that does not answer is unknown, and claims nothing", () => {
    const r = networkAllowlistReading(hosts, { kind: "unreachable" });
    expect(r.state).toBe("unknown"); expect(r.say).not.toContain("only these");
  });
  const base: CodeReadyDeps = {
    setting: (key) => (key === "coding.enabled" ? true : key === NETWORK_ALLOWLIST_KEY ? "pypi.org" : undefined), paused: () => false,
    pieces: async () => ({ stack: "ok", missing: null }), cannotFit: async () => null, runtime: async () => rt({ network_policies: ["none", "hosts"] }), execRoutes: async () => "present",
    gatewayProblem: () => null, workspaceRoot: () => "/w", stackCodingFolder: () => "/w", folderWritable: () => true, slotOn: () => false, sandboxUrl: () => "http://192.0.2.1:3000/code/v1", port: () => 3000,
  };
  test("the ready check carries the list and the state the Stack reported", async () => {
    const on = await codeReady(base);
    expect(on.network_allowlist).toMatchObject({ hosts: ["pypi.org"], state: "enforced" });
    const off = await codeReady({ ...base, runtime: async () => rt({ network_policies: ["none"] }) });
    expect(off.network_allowlist).toMatchObject({ hosts: ["pypi.org"], state: "not_enforced" });
    const none = await codeReady({ ...base, setting: (key) => (key === "coding.enabled" ? true : undefined) });
    expect(none.network_allowlist).toMatchObject({ hosts: [], state: "none" });
  });
});

describe("the CODE-11 card text follows the setting", () => {
  const enforced = { kind: "ok", container_system: "running", image: "i", image_built: true, network: true, detail: "", network_policies: ["none", "hosts"] } as RuntimeReading;
  test("by default the network stays off", () => {
    expect(codeModeWarning({ hosts: [], runtime: enforced })).toBe(DEFAULT_MODE_WARNING);
    expect(DEFAULT_MODE_WARNING).toContain("the network stays off.");
  });
  test("with a list the Stack enforces, the card names the sites", () => {
    const text = codeModeWarning({ hosts: ["pypi.org", "registry.npmjs.org"], runtime: enforced });
    expect(text).toContain("except these sites an admin allowed: pypi.org, registry.npmjs.org");
  });
  test("with a list the Stack does not enforce, the card still says the network stays off", () => {
    expect(codeModeWarning({ hosts: ["pypi.org"], runtime: { ...enforced, network_policies: ["none"] } as RuntimeReading })).toBe(DEFAULT_MODE_WARNING);
    expect(codeModeWarning({ hosts: ["pypi.org"], runtime: { kind: "unreachable" } })).toBe(DEFAULT_MODE_WARNING);
  });
});
