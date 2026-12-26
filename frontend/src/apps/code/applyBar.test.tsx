// H3: the "Apply to my folder" bar in the Changes tab, tested against the hub's routes (backend/src/routes/codingSessions.ts):
// GET /{id}/apply plans, POST /{id}/apply writes (a 409 names the files), POST /{id}/apply/undo puts the folder back.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { ChangesTab } from "./SessionTabs";
import type { CodeSession } from "./codeApi";

const realFetch = globalThis.fetch;
const sessionOf = (kind: "hub_folder" | "none"): CodeSession => ({
  id: "csess-abc123", title: "Fix the thermostat", mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z",
  repo: kind === "hub_folder" ? { kind: "hub_folder", path: "thermostat", base_branch: "main", work_branch: "code/x" } : { kind: "none", base_branch: "main", work_branch: "code/x" },
});
const activity = { commands: [], files: [], plan: null };

let calls: string[] = [];
let planBody: unknown = { added: ["src/new.ts"], modified: ["src/old.ts"], deleted: [], applied: false };
let applyBody: unknown = { added: ["src/new.ts"], modified: ["src/old.ts"], deleted: [], applied: false };
let applyStatus = 200;

beforeEach(() => {
  calls = []; applyStatus = 200;
  planBody = { added: ["src/new.ts"], modified: ["src/old.ts"], deleted: [], applied: false };
  applyBody = { added: ["src/new.ts"], modified: ["src/old.ts"], deleted: [], applied: false };
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path.endsWith("/changes")) return Promise.resolve(Response.json({ available: true, files: [{ path: "src/a.ts", additions: 1, deletions: 0, binary: false }], diff: "", truncated: false }));
    if (path.endsWith("/apply/undo")) return Promise.resolve(Response.json({ ok: true }));
    if (path.endsWith("/apply")) return Promise.resolve((init?.method ?? "GET") === "POST" ? Response.json(applyBody, { status: applyStatus }) : Response.json(planBody));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const open = (kind: "hub_folder" | "none", busy = false) => renderWithQueryClient(
  <ChangesTab session={sessionOf(kind)} activity={activity} context={undefined} busy={busy} onUndo={() => {}} onPush={() => {}} onPullRequest={() => {}} />,
);

describe("the apply bar", () => {
  test("a scratch session gets no apply bar", async () => {
    open("none");
    await within(document.body).findByText(/files? changed/);
    expect(within(document.body).queryByText("Apply to my folder")).toBeNull();
  });
  test("a hub folder session offers Apply to my folder, disabled while the session is working", async () => {
    open("hub_folder", true);
    await within(document.body).findByText(/files? changed/);
    expect((within(document.body).getByRole("button", { name: "Apply to my folder" }) as HTMLButtonElement).disabled).toBe(true);
  });
  test("the plan loads on press, Apply posts once and shows Undo", async () => {
    open("hub_folder");
    fireEvent.click(await within(document.body).findByRole("button", { name: "Apply to my folder" }));
    await within(document.body).findByText("1 added, 1 modified, 0 deleted");
    expect(await within(document.body).findByText("src/new.ts")).toBeTruthy();
    expect(await within(document.body).findByText("src/old.ts")).toBeTruthy();
    fireEvent.click(within(document.body).getByRole("button", { name: "Apply" }));
    await within(document.body).findByText("Applied to your folder.");
    expect(calls.filter((c) => c === "POST /api/code/sessions/csess-abc123/apply")).toHaveLength(1);
    expect(within(document.body).getByRole("button", { name: "Undo" })).toBeTruthy();
  });
  test("a 409 refusal shows the server's sentence and the files that caused it", async () => {
    applyStatus = 409;
    applyBody = { error: "The folder moved on. Merge these first, then apply again.", files: ["src/b.ts", "src/c.ts"] };
    open("hub_folder");
    fireEvent.click(await within(document.body).findByRole("button", { name: "Apply to my folder" }));
    fireEvent.click(await within(document.body).findByRole("button", { name: "Apply" }));
    const alert = await within(document.body).findByRole("alert");
    expect(within(alert).getByText("The folder moved on. Merge these first, then apply again.")).toBeTruthy();
    expect(within(alert).getByText("src/b.ts")).toBeTruthy();
    expect(within(alert).getByText("src/c.ts")).toBeTruthy();
  });
  test("nothing to change says so", async () => {
    planBody = { added: [], modified: [], deleted: [], applied: false };
    open("hub_folder");
    fireEvent.click(await within(document.body).findByRole("button", { name: "Apply to my folder" }));
    await within(document.body).findByText("There is nothing new to apply.");
  });
  test("Undo posts and restores the folder", async () => {
    open("hub_folder");
    fireEvent.click(await within(document.body).findByRole("button", { name: "Apply to my folder" }));
    fireEvent.click(await within(document.body).findByRole("button", { name: "Apply" }));
    await within(document.body).findByText("Applied to your folder.");
    fireEvent.click(within(document.body).getByRole("button", { name: "Undo" }));
    await within(document.body).findByText("Your folder is back the way it was.");
    expect(calls).toContain("POST /api/code/sessions/csess-abc123/apply/undo");
  });
});
