// W1-C (N2): "New session here" starts a new session with the same folder, branch, mode and level. Written first; fails until newSessionHere.ts exists.
// H3: a Folder chip on the New session page picks one of your projects folders, or uploads a folder or one archive into a new one.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { runsInFacts } from "./codeTranscript";
import { codeApi } from "./codeApi";
import { newSessionHereHref, startingChoicesFrom } from "./newSessionHere";
import { NewSession } from "./NewSession";
import { resetPickStore, setPick } from "@/shell/composer/composerPick";
import type { CodeSession } from "./codeApi";

const session = (over: Partial<CodeSession>): CodeSession => ({
  id: "csess-aaaaaa", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "auto_edit", state: "idle", tier: "boost",
  changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z", ...over,
});
const connections = [{ id: "gc-1", kind: "github" as const, status: "active" }, { id: "gc-2", kind: "gitea" as const, status: "active" }, { id: "gc-3", kind: "github" as const, status: "revoked" }];

describe("newSessionHere", () => {
  test("the link carries the session id and nothing else", () => {
    expect(newSessionHereHref("csess-aaaaaa")).toBe("/apps/code?like=csess-aaaaaa");
  });
  test("a scratch session gives scratch, with the same mode and level", () => {
    expect(startingChoicesFrom(session({}), connections)).toEqual({ mode: "auto_edit", tier: "boost", connectionId: "none", fullName: "", baseBranch: "main" });
  });
  test("a github session finds the person's active github connection and keeps the repository and base branch", () => {
    const s = session({ mode: "plan", repo: { kind: "github", full_name: "willow/thermostat", base_branch: "develop", work_branch: "w" } });
    expect(startingChoicesFrom(s, connections)).toEqual({ mode: "plan", tier: "boost", connectionId: "gc-1", fullName: "willow/thermostat", baseBranch: "develop" });
  });
  test("a repository whose connection is gone falls back to scratch", () => {
    const s = session({ repo: { kind: "github", full_name: "willow/thermostat", base_branch: "main", work_branch: "w" } });
    expect(startingChoicesFrom(s, [{ id: "gc-3", kind: "github", status: "revoked" }]).connectionId).toBe("none");
  });
  test("a missing session gives the plain defaults", () => {
    expect(startingChoicesFrom(undefined, connections)).toEqual({ mode: "ask", tier: undefined, connectionId: "none", fullName: "", baseBranch: "main" });
  });
});

const realFetch = globalThis.fetch;
let calls: string[] = [];
let posted: { repo?: { kind: string; path?: string; base_branch?: string; work_branch?: string } } = {};
let uploadReply: { status: number; body: unknown } = { status: 200, body: { host_id: "hub", path: "projects/thermostat", files: 2, bytes: 24, skipped: 0, scan: "clean" } };

beforeEach(() => {
  calls = []; posted = {};
  uploadReply = { status: 200, body: { host_id: "hub", path: "projects/thermostat", files: 2, bytes: 24, skipped: 0, scan: "clean" } };
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? "GET";
    calls.push(`${method} ${url}`);
    if (url.includes("/api/code/import/browse")) {
      const path = new URL(url, "http://hub.example").searchParams.get("path") ?? "";
      return Promise.resolve(Response.json({ host_id: "hub", path, folders: path === "" ? [{ name: "thermostat", has_git: true }] : [] }));
    }
    if (url.endsWith("/api/code/import/upload")) return Promise.resolve(Response.json(uploadReply.body, { status: uploadReply.status }));
    if (url.endsWith("/api/code/sessions/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    if (url.endsWith("/api/code/readiness")) return Promise.resolve(Response.json({ ready: true, reason: "ready", line: null, can_fix: true }));
    if (url.endsWith("/api/coding/ready")) return Promise.resolve(Response.json({ ready: false, first_missing: null, items: [] }));
    if (url.endsWith("/git-connections")) return Promise.resolve(Response.json({ connections: [] }));
    if (url.endsWith("/api/code/sessions") && method === "POST") { posted = JSON.parse(String(init?.body)) as typeof posted; return Promise.resolve(Response.json(session({}), { status: 201 })); }
    if (url.endsWith("/api/code/sessions")) return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const openPage = () => renderWithQueryClient(<MemoryRouter initialEntries={["/apps/code"]}><NewSession /></MemoryRouter>);
const composerBox = async (): Promise<HTMLTextAreaElement> => waitFor(() => {
  const el = document.querySelector("textarea") as HTMLTextAreaElement | null;
  if (!el) throw new Error("no composer box");
  return el;
});
const pressChip = async () => {
  await within(document.body).findByText("What should we build?");
  fireEvent.click(within(document.body).getByRole("button", { name: "Folder" }));
};

describe("H3: the Folder chip on New session", () => {
  test("the Folder chip lists the projects folders", async () => {
    openPage();
    await pressChip();
    await waitFor(() => expect(calls.some((c) => c.includes("/api/code/import/browse?path="))).toBe(true));
    expect(document.querySelector('[aria-label="My projects"]')).toBeTruthy();
    expect(await within(document.body).findByText("thermostat")).toBeTruthy();
  });
  test("choosing a folder and sending starts a session on that folder", async () => {
    openPage();
    await pressChip();
    fireEvent.click(await within(document.body).findByText("thermostat"));
    fireEvent.click(await within(document.body).findByRole("button", { name: "Use this folder" }));
    const box = await composerBox();
    fireEvent.change(box, { target: { value: "Fix the thermostat" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(calls).toContain("POST /api/code/sessions"));
    const repo: { kind?: string; path?: string; base_branch?: string; work_branch?: string } = posted.repo ?? {};
    expect(repo).toMatchObject({ kind: "hub_folder", path: "projects/thermostat", base_branch: "main" });
    expect(String(repo.work_branch)).toMatch(/^maipai\//);
  });
  test("an upload error shows the hub's plain sentence", async () => {
    uploadReply = { status: 409, body: { error: "A folder named thermostat is already there. Pick another name, then upload again." } };
    openPage();
    await pressChip();
    const input = await waitFor(() => {
      const el = document.querySelector('input[type="file"][accept=".zip,.tar.gz"]') as HTMLInputElement | null;
      if (!el) throw new Error("no archive input");
      return el;
    });
    fireEvent.change(input, { target: { files: [new File(["zip"], "thermostat.zip")] } });
    expect(await within(document.body).findByText("A folder named thermostat is already there. Pick another name, then upload again.")).toBeTruthy();
  });
});

describe("H3: the folder's name and shape", () => {
  test("Runs in names the copied folder, without the projects prefix", () => {
    expect(runsInFacts(session({ repo: { kind: "hub_folder", path: "projects/thermostat", base_branch: "main", work_branch: "maipai/fix" } }))).toEqual(["Runs in Folder thermostat"]);
  });
  test("a folder upload keeps each file's path inside the folder", async () => {
    let sent: string[] = [];
    globalThis.fetch = mock((_input: RequestInfo | URL, init?: RequestInit) => {
      sent = (init!.body as FormData).getAll("files").map((entry) => (entry as File).name);
      return Promise.resolve(Response.json({ host_id: "hub", path: "projects/thermostat", files: 1, bytes: 1, skipped: 0, scan: "clean" }));
    }) as unknown as typeof fetch;
    const file = new File(["x"], "app.ts");
    Object.defineProperty(file, "webkitRelativePath", { value: "thermostat/src/app.ts" });
    await codeApi.uploadProject("thermostat", { files: [file] });
    expect(sent).toEqual(["src/app.ts"]);
  });
});

describe("New session with a provider that is out of usage (PREP-49)", () => {
  test("Send is off and one line under the box says why; Local sends again", async () => {
    resetPickStore();
    setPick({ choice: { kind: "code", agent: "codex", model: "m", effort: "low" } });
    const view = renderWithQueryClient(<MemoryRouter initialEntries={["/apps/code"]}><NewSession /></MemoryRouter>);
    fireEvent.change(await composerBox(), { target: { value: "fix the test" } });
    view.queryClient.setQueryData(["code-worker-options", "codex"], { state: "ready", line: null, models: [], efforts: [], current: { model: null, effort: null }, limits: { windows: [{ window: "five_hour", label: "5h", used_percent: 100, resets_at: new Date(Date.now() + 3_600_000).toISOString() }], exhausted: true } });
    await waitFor(() => expect(document.querySelector('[data-slot="aui_composer-hold"]')?.textContent).toContain("Codex is out of usage until"));
    expect((document.querySelector('[aria-label="Send message"]') as HTMLButtonElement).disabled).toBe(true);
    act(() => setPick({ choice: { kind: "code", agent: "local", model: "standard", effort: "medium" } }));
    await waitFor(() => expect((document.querySelector('[aria-label="Send message"]') as HTMLButtonElement).disabled).toBe(false));
    resetPickStore();
  });
});
