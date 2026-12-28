// Phase 2 route gate: every route the P2 integration adds or changes that touches an outside coding agent, an account of the person's own or a helper session
// refuses a teen, a child and an adult-controlled guest who own the session, even when a Coding grant would otherwise admit them. The admin routes refuse all
// three as well. Another person's session id stays a 404 (codingIsolation.test.ts); here the caller owns the resource and is simply not allowed.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import * as apiKeys from "@/lib/apiKeys";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { TestClient } from "./client";
import { ENV, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
let localId = ""; let codexId = ""; let claudeId = "";
const body = (over: object = {}) => ({ title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV, ...over });
const VARIANTS = [
  { name: "teen", role: "teen", controls: null },
  { name: "child", role: "child", controls: null },
  { name: "guest with adult controls", role: "guest", controls: "adult" },
] as const;

beforeEach(async () => {
  rig = startRig(); client = new TestClient(); setOutsideCredentialCheck(() => true);
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const make = async () => ((await (await client.post("/api/code/sessions", body())).json()) as { id: string }).id;
  localId = await make(); codexId = await make(); claudeId = await make();
  db.update(codingSessions).set({ worker: "codex" }).where(eq(codingSessions.id, codexId)).run();
  db.update(codingSessions).set({ worker: "claude-code" }).where(eq(codingSessions.id, claudeId)).run();
});
afterEach(() => { setOutsideCredentialCheck(null); rig.restore(); });

function become(v: (typeof VARIANTS)[number]): void {
  db.update(people).set({ role: v.role, controls: v.controls }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
}
const call = (method: string, path: string, payload?: unknown) => client.request(path, { method, ...(payload === undefined ? {} : { body: payload }) });
/** Every route name with its status, so a failure names the route that let the person through. */
async function statuses(calls: Array<[string, Promise<Response>]>): Promise<Record<string, number>> {
  const out: Record<string, number> = {}; for (const [name, pending] of calls) out[name] = (await pending).status; return out;
}
const all403 = (names: string[]): Record<string, number> => Object.fromEntries(names.map((n) => [n, 403]));
const S = (id: string) => `/api/code/sessions/${id}`;

describe("accounts routes: adults only", () => {
  for (const v of VARIANTS) test(`${v.name} owning the account is refused on every accounts route`, async () => {
    become(v);
    const a = "/api/code/accounts";
    const got = await statuses([
      ["GET accounts", call("GET", a)], ["PUT key", call("PUT", `${a}/anthropic/key`, { key: "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" })], ["DELETE key", call("DELETE", `${a}/anthropic/key`)],
      ["POST check", call("POST", `${a}/claude_code/check`)], ["POST connect", call("POST", `${a}/claude_code/connect`)], ["GET connect", call("GET", `${a}/claude_code/connect`)],
      ["POST connect/cancel", call("POST", `${a}/codex/connect/cancel`)], ["DELETE connect", call("DELETE", `${a}/codex/connect`)],
      ["GET people", call("GET", `${a}/people`)], ["GET usage", call("GET", `${a}/usage`)], ["GET limits", call("GET", `${a}/limits`)],
    ]);
    expect(got).toEqual(all403(Object.keys(got)));
  });
});

describe("admin and own outside routes", () => {
  for (const v of VARIANTS) test(`${v.name} is refused on the admin overview, write and counts, and on their own sends`, async () => {
    become(v);
    const got = await statuses([
      ["GET admin/outside", call("GET", "/api/code/admin/outside")], ["PUT admin/outside/:id", call("PUT", `/api/code/admin/outside/${actor.id}`, { workers: [] })],
      ["GET admin/outside/counts", call("GET", "/api/code/admin/outside/counts")], ["GET outside/sends", call("GET", "/api/code/outside/sends")],
    ]);
    expect(got).toEqual(all403(Object.keys(got)));
  });
});

describe("worker routes and session routes, with a Coding grant standing", () => {
  for (const v of VARIANTS) test(`${v.name} who owns the session is refused (an admitting grant does not help)`, async () => {
    become(v);
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      const got = await statuses([
        ["GET codex/options", call("GET", "/api/code/workers/codex/options")],
        ["GET codex choice", call("GET", `/api/code/workers/codex/sessions/${codexId}/choice`)], ["PUT codex choice", call("PUT", `/api/code/workers/codex/sessions/${codexId}/choice`, { effort: "low" })],
        ["GET claude-code/options", call("GET", "/api/code/workers/claude-code/options")],
        ["GET claude-code choice", call("GET", `/api/code/workers/claude-code/sessions/${claudeId}/choice`)], ["PUT claude-code choice", call("PUT", `/api/code/workers/claude-code/sessions/${claudeId}/choice`, { effort: "low" })],
        ["GET commands", call("GET", `${S(codexId)}/commands`)],
        ["POST children", call("POST", `${S(localId)}/children`, { worker: "codex", brief: "review it" })],
        ["PUT mode full_access", call("PUT", `${S(localId)}/mode`, { mode: "full_access", confirm: "allow" })],
        ["POST messages + attachment", call("POST", `${S(codexId)}/messages`, { text: "go", attachments: [{ kind: "file", name: "a.txt", path: "a.txt" }] })],
        // A granted teen may send into their own local session (covered below); everyone else here may not.
        ...(v.role === "teen" ? [] : [
          ["POST send-to-agent", call("POST", `${S(localId)}/send-to-agent`, { message_id: "cmsg-none" })],
          ["POST add-to-project", call("POST", `${S(localId)}/add-to-project`, { message_id: "cmsg-none", part_index: 0 })],
        ] as Array<[string, Promise<Response>]>),
      ]);
      expect(got).toEqual(all403(Object.keys(got)));
    } finally { admit.mockRestore(); }
  });
  for (const v of VARIANTS) test(`${v.name} whose Coding access is gone cannot list helpers or read commands and instruction files`, async () => {
    become(v);
    const got = await statuses([["GET children", call("GET", `${S(localId)}/children`)], ["GET commands", call("GET", `${S(localId)}/commands`)], ["GET context-files", call("GET", `${S(localId)}/context-files`)]]);
    expect(got).toEqual(all403(Object.keys(got)));
  });
  test("a granted teen on the local coder gets no instruction file names and no outside-agent commands (intentional: an empty answer, not a refusal)", async () => {
    become(VARIANTS[0]);
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      const files = await call("GET", `${S(localId)}/context-files`); expect(files.status).toBe(403);
      expect(await files.json()).toMatchObject({ error: expect.any(String) });
      const commands = await call("GET", `${S(localId)}/commands`); expect(commands.status).toBe(200);
      expect(await commands.json()).toMatchObject({ worker: "local", available: false, commands: [] });
    } finally { admit.mockRestore(); }
  });
  test("a guest with adult controls cannot use Full access or get it offered", async () => {
    become(VARIANTS[2]);
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      const modes = await call("GET", "/api/code/sessions/modes");
      expect(modes.status).toBe(200);
      expect(((await modes.json()) as { modes: { id: string }[] }).modes.map((m: { id: string }) => m.id)).not.toContain("full_access");
    } finally { admit.mockRestore(); }
  });
});

test("route gate errors include their refusal text", async () => {
  become(VARIANTS[2]);
  const response = await call("GET", `${S(localId)}/context-files`);
  expect(response.status).toBe(403);
  expect(((await response.json()) as { error: string }).error).toContain("Coding is not allowed");
});

/** Jesse's ruling (2026-12-26, "we permission and that's all we care about"): an admin's explicit grant lets a specific teen use the local coder, including
 * send-to-agent and add-to-project on their own local session. Outside agents and Full access stay refused for every child and teen, grant or not. */
const outsideCalls = (): Array<[string, Promise<Response>]> => {
  const a = "/api/code/accounts";
  return [
    ["GET accounts", call("GET", a)], ["PUT key", call("PUT", `${a}/anthropic/key`, { key: "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" })],
    ["POST check", call("POST", `${a}/claude_code/check`)], ["POST connect", call("POST", `${a}/codex/connect`)], ["GET usage", call("GET", `${a}/usage`)], ["GET limits", call("GET", `${a}/limits`)],
    ["POST outside session", call("POST", "/api/code/sessions", body({ worker: "codex" }))], ["POST claude-code session", call("POST", "/api/code/sessions", body({ worker: "claude-code" }))],
    ["GET codex choice", call("GET", `/api/code/workers/codex/sessions/${codexId}/choice`)], ["GET commands (outside)", call("GET", `${S(codexId)}/commands`)],
    ["POST attachment (outside)", call("POST", `${S(codexId)}/messages`, { text: "go", attachments: [{ kind: "file", name: "a.txt", path: "a.txt" }] })],
    ["PUT mode full_access (local)", call("PUT", `${S(localId)}/mode`, { mode: "full_access", confirm: "allow" })],
    ["PUT mode full_access (outside)", call("PUT", `${S(claudeId)}/mode`, { mode: "full_access", confirm: "allow" })],
    ["POST send-to-agent (outside)", call("POST", `${S(codexId)}/send-to-agent`, { message_id: "cmsg-none" })],
    ["POST add-to-project (outside)", call("POST", `${S(claudeId)}/add-to-project`, { message_id: "cmsg-none", part_index: 0 })],
  ];
};

const localCompanionCalls = (): Array<[string, Promise<Response>]> => [
  ["POST send-to-agent", call("POST", `${S(localId)}/send-to-agent`, { message_id: "cmsg-none" })],
  ["POST add-to-project", call("POST", `${S(localId)}/add-to-project`, { message_id: "cmsg-none", part_index: 0 })],
];

describe("a teen with an admin's explicit grant: the local coder only", () => {
  test("send-to-agent and add-to-project pass the gate on their own local session (the unknown message is what refuses)", async () => {
    become(VARIANTS[0]);
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      const got = await statuses(localCompanionCalls());
      for (const status of Object.values(got)) expect(status).not.toBe(403);
    } finally { admit.mockRestore(); }
  });
  test("a child and a guest with adult controls stay refused on the local session, grant standing", async () => {
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      for (const v of [VARIANTS[1], VARIANTS[2]]) {
        become(v);
        const got = await statuses(localCompanionCalls());
        expect(got).toEqual(all403(Object.keys(got)));
      }
    } finally { admit.mockRestore(); }
  });
  test("a teen with no grant is refused them", async () => {
    become(VARIANTS[0]);
    const got = await statuses(localCompanionCalls());
    expect(got).toEqual(all403(Object.keys(got)));
  });
  test("the local coder session and turn are allowed", async () => {
    become(VARIANTS[0]);
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      expect((await call("POST", "/api/code/sessions", body())).status).toBe(201);
      expect((await call("GET", S(localId))).status).toBe(200);
      expect((await call("POST", `${S(localId)}/messages`, { text: "look at the readme" })).status).toBe(202);
    } finally { admit.mockRestore(); }
  });
  test("every outside route is refused with the grant standing", async () => {
    become(VARIANTS[0]);
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      const got = await statuses(outsideCalls());
      expect(got).toEqual(all403(Object.keys(got)));
    } finally { admit.mockRestore(); }
  });
});

describe("a teen without the grant, and a child with or without it", () => {
  test("a teen with no grant is refused the local coder too (main's default: off for teens)", async () => {
    become(VARIANTS[0]);
    const got = await statuses([["POST session", call("POST", "/api/code/sessions", body())], ["GET session", call("GET", S(localId))], ["POST message", call("POST", `${S(localId)}/messages`, { text: "go" })]]);
    expect(got).toEqual(all403(Object.keys(got)));
  });
  test("a child is refused the local coder without a grant, and every outside route even with an admitting grant", async () => {
    become(VARIANTS[1]);
    const noGrant = await statuses([["POST session", call("POST", "/api/code/sessions", body())], ["GET session", call("GET", S(localId))], ["POST message", call("POST", `${S(localId)}/messages`, { text: "go" })]]);
    expect(noGrant).toEqual(all403(Object.keys(noGrant)));
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      const got = await statuses(outsideCalls());
      expect(got).toEqual(all403(Object.keys(got)));
    } finally { admit.mockRestore(); }
  });
});

describe("an adult is not refused (the gate is not a blanket 403)", () => {
  test("the owner reads their own accounts, helpers and the admin overview", async () => {
    expect((await call("GET", "/api/code/admin/outside")).status).toBe(200);
    expect((await call("GET", "/api/code/accounts/limits")).status).toBe(200);
    expect((await call("GET", `${S(localId)}/children`)).status).toBe(200);
  });
});
