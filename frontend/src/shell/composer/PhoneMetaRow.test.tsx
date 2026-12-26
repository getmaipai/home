import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { codeApi } from "@/apps/code/codeApi";
import { api, type Roster } from "@/lib/api";
import { ChatAgeBandContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { ChatWorkspaceFooter } from "@/shell/ChatWorkspaceFooter";
import { OPEN_WORKSPACE_CHANGES_EVENT } from "@/shell/workspacePaneSignal";
import { PhoneMetaRow } from "./PhoneMetaRow";

const original = { view: codeApi.view, context: codeApi.context, access: api.codingAccess, matchMedia: window.matchMedia };
const media = (phone: boolean) => ((query: string) => ({ matches: phone && /max-width/.test(query), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

afterEach(() => {
  cleanup();
  setChatWorkspace(null);
  Object.assign(codeApi, { view: original.view, context: original.context });
  api.codingAccess = original.access;
  window.matchMedia = original.matchMedia;
});

const facts = { permissionMode: "Asks first", filesChanged: 6, model: "Codex", contextPercent: 32, repo: "bramble-notes", branch: "main" };

describe("PhoneMetaRow", () => {
  test("one quiet row: mode chooser, files count, worker and context; the folder sits on its own muted line", () => {
    const view = render(<PhoneMetaRow facts={facts} mode="ask" onMode={() => {}} />);
    const rows = view.container.querySelectorAll("[data-slot=phone-meta-row]");
    expect(rows.length).toBe(1);
    const row = rows[0]!;
    expect(row.className).not.toMatch(/flex-wrap/);
    expect(row.querySelector("[data-fact=mode]")?.textContent).toContain("Asks first");
    expect(row.querySelector("[data-fact=files]")?.textContent).toContain("6");
    expect(row.querySelector("[data-fact=model]")?.textContent).toContain("Codex");
    expect(row.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")).toBe("32");
    expect(row.textContent).not.toContain("bramble-notes");
    expect(view.container.querySelector("[data-slot=phone-meta-folder]")?.textContent).toContain("bramble-notes");
  });
  test("tapping the files count asks the shell to open the pane on its Changes tab", () => {
    let heard = 0;
    const listener = () => { heard += 1; };
    window.addEventListener(OPEN_WORKSPACE_CHANGES_EVENT, listener);
    const view = render(<PhoneMetaRow facts={facts} mode="ask" onMode={() => {}} />);
    fireEvent.click(view.getByRole("button", { name: /6 files changed/i }));
    window.removeEventListener(OPEN_WORKSPACE_CHANGES_EVENT, listener);
    expect(heard).toBe(1);
  });
});

describe("ChatWorkspaceFooter on a phone", () => {
  const person = { id: "p1" } as unknown as Roster;
  beforeEach(() => {
    codeApi.view = (async () => ({ session: { id: "s1", mode: "ask", changes: { files: 3, additions: 1, deletions: 0 }, repo: { kind: "hub_folder", path: "projects/bramble-notes" }, agent_kind: "codex" } })) as never;
    codeApi.context = (async () => ({ used_tokens: 10, window_tokens: 100, source: "engine" })) as never;
  });
  const mount = (allowed: boolean, phone: boolean) => {
    window.matchMedia = media(phone);
    api.codingAccess = (async () => ({ allowed, can_create: allowed })) as never;
    setChatWorkspace("s1", "c1");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={person}><ChatAgeBandContext.Provider value="adult"><ChatWorkspaceFooter /></ChatAgeBandContext.Provider></WakeWordPersonContext.Provider></QueryClientProvider>);
  };
  test("shows the one meta row and no separate status footer", async () => {
    const view = mount(true, true);
    await waitFor(() => expect(view.container.querySelector("[data-slot=phone-meta-row]")).not.toBeNull());
    expect(view.container.querySelector("[data-slot=status-footer]")).toBeNull();
    expect(view.container.querySelectorAll("[data-slot=phone-meta-row]").length).toBe(1);
  });
  test("a person with coding off gets no coding meta at all", async () => {
    const view = mount(false, true);
    await waitFor(() => expect(codeApi.view).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.container.querySelector("[data-slot=phone-meta-row]")).toBeNull();
    expect(view.container.querySelector("[data-slot=status-footer]")).toBeNull();
  });
  test("desktop keeps the status footer", async () => {
    const view = mount(true, false);
    await waitFor(() => expect(view.container.querySelector("[data-slot=status-footer]")).not.toBeNull());
    expect(view.container.querySelector("[data-slot=phone-meta-row]")).toBeNull();
  });
});
