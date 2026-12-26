// P3-FO-10-SYNC: a worktree row says how far it is from the base branch, updates from it after a confirm, and on a conflict lists the files with two taps:
// ask the worker to fix it (one message, only with a session) or undo the update. Nothing is sent without the tap.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Route, Routes } from "react-router-dom";
import { ProjectDetailPage } from "@/apps/projects/ProjectDetailPage";
import { fakeHub, person, renderAt, worktree, WORKTREES, type FakeHub } from "@/apps/projects/projectsTestKit";

const original = globalThis.fetch;
const T = "/api/code/projects/proj-bramble/worktrees/wtree-a";
const state = (over: Record<string, unknown> = {}) => ({ base_branch: "main", ahead: 2, behind: 3, has_remote: true, fetched: false, remote_ahead: null, remote_behind: null, uncommitted: false, in_progress: null, conflict_files: [], ...over });
let hub: FakeHub;
let sync: Record<string, unknown>;
let fetchAnswer: { status: number; body: unknown } | null;
let updateAnswer: { status: number; body: unknown };
let sent: { path: string; text: string }[];

const install = (trees = WORKTREES) => {
  hub = fakeHub(true, undefined, trees);
  const inner = hub.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(typeof input === "string" ? input : input.toString(), "http://hub.example.com").pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    const record = () => hub.calls.push({ method, path, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    if (path === `${T}/sync` && method === "GET") { record(); return Response.json(sync); }
    if (path === `${T}/sync/fetch`) { record(); return fetchAnswer ? Response.json(fetchAnswer.body, { status: fetchAnswer.status }) : Response.json({ ...sync, fetched: true }); }
    if (path === `${T}/sync/update`) { record(); return Response.json(updateAnswer.body, { status: updateAnswer.status }); }
    if (path === `${T}/sync/abort`) { record(); sync = state({ ahead: 2, behind: 3 }); return Response.json(sync); }
    if (/^\/api\/code\/sessions\/[^/]+\/messages$/.test(path) && method === "POST") { record(); sent.push({ path, text: JSON.parse(String(init?.body)).text }); return Response.json({ turn_id: "t1" }); }
    return inner(input, init);
  }) as typeof fetch;
};
beforeEach(() => {
  sync = state(); sent = []; fetchAnswer = null;
  updateAnswer = { status: 200, body: { result: "updated", strategy: "merge", source: "remote", files: [], aborted: false, head: "abc1234" } };
  install();
});
afterEach(() => { cleanup(); globalThis.fetch = original; });
const open = async () => {
  const v = renderAt(<Routes><Route path="/projects/:id" element={<ProjectDetailPage person={person()} />} /></Routes>, "/projects/proj-bramble");
  await waitFor(() => expect(v.getByRole("button", { name: "Checkpoint" })).toBeTruthy());
  return v;
};
const called = (suffix: string) => hub.calls.filter((c) => c.method === "POST" && c.path === `${T}/${suffix}`);
const CONFLICT = { result: "conflicts", strategy: "merge", source: "remote", files: ["src/notes.ts", "src/sort.ts"], aborted: false, head: "abc1234" };

describe("Worktree sync with the base branch", () => {
  test("shows how far ahead and behind in words", async () => {
    const v = await open();
    expect(await v.findByText("2 ahead, 3 behind")).toBeTruthy();
  });

  test("shows nothing when both are zero", async () => {
    sync = state({ ahead: 0, behind: 0 });
    const v = await open();
    await waitFor(() => expect(hub.calls.some((c) => c.path === `${T}/sync`)).toBe(true));
    expect(within(v.getByRole("region", { name: /^Worktrees/ })).queryByText(/ahead|behind/)).toBeNull();
  });

  test("Update asks first, then fetches with confirm and updates", async () => {
    const v = await open();
    fireEvent.click(await v.findByRole("button", { name: "Update" }));
    expect(called("sync/fetch")).toHaveLength(0);
    expect(called("sync/update")).toHaveLength(0);
    fireEvent.click(await v.findByRole("button", { name: "Update branch" }));
    await waitFor(() => expect(called("sync/update")).toHaveLength(1));
    expect(called("sync/fetch")[0]?.body).toEqual({ confirm: true });
    expect(called("sync/update")[0]?.body).toMatchObject({ source: "remote" });
  });

  test("a refusal from the hub shows as the hub's own sentence", async () => {
    updateAnswer = { status: 409, body: { error: "Commit them first, then update." } };
    const v = await open();
    fireEvent.click(await v.findByRole("button", { name: "Update" }));
    fireEvent.click(await v.findByRole("button", { name: "Update branch" }));
    expect(await v.findByText("Commit them first, then update.")).toBeTruthy();
  });

  test("a conflict lists the files; Ask the worker sends one message with them", async () => {
    updateAnswer = { status: 200, body: CONFLICT };
    const v = await open();
    fireEvent.click(await v.findByRole("button", { name: "Update" }));
    fireEvent.click(await v.findByRole("button", { name: "Update branch" }));
    expect(await v.findByText("src/notes.ts")).toBeTruthy();
    expect(v.getByText("src/sort.ts")).toBeTruthy();
    expect(sent).toHaveLength(0);
    fireEvent.click(v.getByRole("button", { name: "Ask the worker to fix it" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.path).toBe("/api/code/sessions/csess-demoactive/messages");
    expect(sent[0]?.text).toBe("The update from the base branch hit conflicts in these files:\nsrc/notes.ts\nsrc/sort.ts\nResolve them and tell me what you chose.");
  });

  test("no session means no Ask the worker", async () => {
    install([worktree("wtree-a", "proj-bramble", null, "maipai/sort-the-notes-newest-first"), ...WORKTREES.slice(1)]);
    updateAnswer = { status: 200, body: CONFLICT };
    const v = await open();
    fireEvent.click(await v.findByRole("button", { name: "Update" }));
    fireEvent.click(await v.findByRole("button", { name: "Update branch" }));
    expect(await v.findByText("src/notes.ts")).toBeTruthy();
    expect(v.queryByRole("button", { name: "Ask the worker to fix it" })).toBeNull();
    expect(v.getByRole("button", { name: "Undo the update" })).toBeTruthy();
  });

  test("Undo the update calls the abort route", async () => {
    updateAnswer = { status: 200, body: CONFLICT };
    const v = await open();
    fireEvent.click(await v.findByRole("button", { name: "Update" }));
    fireEvent.click(await v.findByRole("button", { name: "Update branch" }));
    fireEvent.click(await v.findByRole("button", { name: "Undo the update" }));
    await waitFor(() => expect(called("sync/abort")).toHaveLength(1));
    await waitFor(() => expect(v.queryByText("src/notes.ts")).toBeNull());
  });

  test("a refused fetch keeps its sentence and offers the copy on this hub, which updates without a fetch", async () => {
    fetchAnswer = { status: 409, body: { error: "Connect example.com in Settings, Coding, then fetch again." } };
    updateAnswer = { status: 200, body: { ...CONFLICT, source: "base" } };
    const v = await open();
    fireEvent.click(await v.findByRole("button", { name: "Update" }));
    fireEvent.click(await v.findByRole("button", { name: "Update branch" }));
    expect(await v.findByText("Connect example.com in Settings, Coding, then fetch again.")).toBeTruthy();
    expect(called("sync/update")).toHaveLength(0);
    fireEvent.click(await v.findByRole("button", { name: "Update from the copy on this hub" }));
    expect(await v.findByText("src/notes.ts")).toBeTruthy();
    expect(called("sync/fetch")).toHaveLength(1);
    expect(called("sync/update")[0]?.body).toMatchObject({ source: "base" });
  });

  test("the project page leaves room for the phone bottom bar, as the other scrolling pages do", () => {
    const page = readFileSync(join(import.meta.dir, "../apps/projects/ProjectDetailPage.tsx"), "utf8");
    expect(page).toContain("pb-[calc(var(--phone-nav-offset)+1rem)]");
  });
});
