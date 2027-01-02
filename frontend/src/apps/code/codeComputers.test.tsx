// CODE-UX-02: which computer a coding session runs on, and each computer's state. Only what the hub says is shown.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { computerOf, toComputers } from "./codeComputers";
import { MemoryRouter } from "react-router-dom";
import { SidebarComputers } from "@/shell/sidebar/SidebarComputers";
import { SessionRow } from "./SessionRow";
import type { CodeSession } from "./codeApi";

const reply = { default_id: "cenv-default", environments: [
  { id: "cenv-default", name: "Default", computer: "This computer" },
  { id: "computer:pcaaaaaa", name: "Study desktop", computer: "Study desktop", online: true },
  { id: "computer:pcbbbbbb", name: "Old laptop", computer: "Old laptop", online: false },
] };

describe("toComputers", () => {
  test("ids match a session's environment_id; the hub that answered is online, the rest say what the hub says", () => {
    expect(toComputers(reply)).toEqual([
      { environmentId: "cenv-default", name: "This computer", state: "online" },
      { environmentId: "cenv-pcaaaaaa", name: "Study desktop", state: "online" },
      { environmentId: "cenv-pcbbbbbb", name: "Old laptop", state: "offline" },
    ]);
  });
  test("a computer the hub says nothing about has no state", () => {
    expect(toComputers({ default_id: "cenv-default", environments: [{ id: "computer:pccccccc", name: "X", computer: "X" }] })[0]!.state).toBeNull();
  });
});

describe("computerOf", () => {
  const computers = toComputers(reply);
  test("names the computer once there is more than one", () => {
    expect(computerOf("cenv-default", computers)?.name).toBe("This computer");
    expect(computerOf("cenv-pcbbbbbb", computers)?.name).toBe("Old laptop");
  });
  test("with the hub alone there is nothing to tell apart", () => {
    expect(computerOf("cenv-default", computers.slice(0, 1))).toBeNull();
  });
  test("a computer no longer listed is another computer, never the hub", () => {
    expect(computerOf("cenv-pczzzzzz", computers.slice(0, 1))?.name).toBe("Another computer");
  });
  test("nothing is guessed before the hub has answered", () => {
    expect(computerOf("cenv-pcaaaaaa", undefined)).toBeNull();
    expect(computerOf(undefined, computers)).toBeNull();
  });
});

describe("SidebarComputers", () => {
  let baseFetch: typeof fetch;
  let body: unknown = reply;
  beforeEach(() => { baseFetch = globalThis.fetch; body = reply; globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch; });
  afterEach(() => { cleanup(); globalThis.fetch = baseFetch; });
  const show = () => render(<QueryClientProvider client={createQueryClient()}><SidebarComputers codingOn /></QueryClientProvider>);

  test("lists each computer with its state", async () => {
    const view = show();
    await waitFor(() => expect(view.getByRole("group", { name: "Computers" })).toBeTruthy());
    const rows = [...view.container.querySelectorAll('[data-slot="sidebar-computer"]')].map((el) => el.textContent);
    expect(rows).toEqual(["This computerOnline", "Study desktopOnline", "Old laptopOffline"]);
  });
  test("on a phone it is one line, with each computer's state one press away", async () => {
    const view = render(<QueryClientProvider client={createQueryClient()}><SidebarComputers codingOn compact /></QueryClientProvider>);
    const summary = await waitFor(() => view.getByRole("button", { name: "Computers: 2 of 3 online" }));
    expect(view.container.querySelector('[data-slot="sidebar-computer"]')).toBeNull();
    fireEvent.click(summary);
    expect(view.container.querySelectorAll('[data-slot="sidebar-computer"]').length).toBe(3);
  });
  test("draws nothing with the hub alone", async () => {
    body = { ...reply, environments: reply.environments.slice(0, 1) };
    const view = show();
    await new Promise((r) => setTimeout(r, 20));
    expect(view.container.querySelector('[data-slot="sidebar-computers"]')).toBeNull();
  });
});

describe("SessionRow", () => {
  const actions = {} as Parameters<typeof SessionRow>[0]["actions"];
  const session = { id: "s1", title: "Redo the gallery", repo: { kind: "hub_folder", path: "projects/clover-site", base_branch: "main", work_branch: "w" }, mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T12:00:00Z" } as CodeSession;
  afterEach(cleanup);
  test("says the folder and the computer on one line", () => {
    const view = render(<MemoryRouter><SessionRow session={session} currentId={undefined} actions={actions} onOpen={() => undefined} computer="Study desktop" /></MemoryRouter>);
    expect(view.container.querySelector('[data-slot="code-row-where"]')?.textContent).toBe("clover-site · Study desktop");
  });
});
