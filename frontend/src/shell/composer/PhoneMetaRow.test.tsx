import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { codeApi } from "@/apps/code/codeApi";
import { api, type Roster } from "@/lib/api";
import { ChatAgeBandContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { getPick, resetPickStore, takeMenuRequest } from "./composerPick";
import { ChatWorkspaceFooter } from "@/shell/ChatWorkspaceFooter";
import { OPEN_WORKSPACE_CHANGES_EVENT } from "@/shell/workspacePaneSignal";
import { PhoneMetaRow } from "./PhoneMetaRow";

const original = { setMode: codeApi.setMode, view: codeApi.view, context: codeApi.context, access: api.codingAccess, matchMedia: window.matchMedia };
const media = (phone: boolean) => ((query: string) => ({ matches: phone && /max-width/.test(query), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

afterEach(() => {
  cleanup();
  resetPickStore();
  setChatWorkspace(null);
  Object.assign(codeApi, { setMode: original.setMode, view: original.view, context: original.context });
  api.codingAccess = original.access;
  window.matchMedia = original.matchMedia;
});

const facts = { permissionMode: "Asks first", filesChanged: 6, model: "Codex", contextPercent: 32, repo: "bramble-notes", branch: "main" };

describe("PhoneMetaRow", () => {
  test("one quiet row: mode chooser, files count, worker and context; the folder sits on its own muted line", () => {
    const view = render(<PhoneMetaRow facts={facts} mode="ask" onMode={() => {}} workerLocked={false} onWorker={() => {}} />);
    const rows = view.container.querySelectorAll("[data-slot=phone-meta-row]");
    expect(rows.length).toBe(1);
    const row = rows[0]!;
    // A fact that does not fit is dropped whole: the row is one clipped line.
    expect(row.className).toMatch(/overflow-hidden/);
    expect(row.className).toMatch(/min-h-6/);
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
    const view = render(<PhoneMetaRow facts={facts} mode="ask" onMode={() => {}} workerLocked={false} onWorker={() => {}} />);
    fireEvent.click(view.getByRole("button", { name: /6 files changed/i }));
    window.removeEventListener(OPEN_WORKSPACE_CHANGES_EVENT, listener);
    expect(heard).toBe(1);
  });
});

describe("PhoneMetaRow counts say what they count (M4)", () => {
  const row = (extra: object = {}, f = facts) => render(<PhoneMetaRow facts={f} mode="ask" onMode={() => {}} workerLocked={false} onWorker={() => {}} {...extra} />);
  test("the changed-files count is written out, never a bare number", () => {
    const view = row();
    expect(view.container.querySelector("[data-fact=files]")?.textContent).toBe("6 files changed");
    cleanup();
    expect(row({}, { ...facts, filesChanged: 1 }).container.querySelector("[data-fact=files]")?.textContent).toBe("1 file changed");
  });
  test("zero changed files shows nothing", () => {
    expect(row({}, { ...facts, filesChanged: 0 }).container.querySelector("[data-fact=files]")).toBeNull();
  });
  test("Allowed shows only when something is allowed, and says it is for this session", () => {
    expect(row({ allowedCount: 0 }).container.querySelector("[data-fact=allowed]")).toBeNull();
    cleanup();
    const view = row({ allowedCount: 3 });
    const allowed = view.container.querySelector("[data-fact=allowed]")!;
    expect(allowed.textContent).toContain("Allowed");
    expect(allowed.textContent).toContain("3");
    expect(allowed.getAttribute("aria-label")).toBe("Allowed for this session, 3");
  });
  test("the row never shows the level: the picker owns it", () => {
    const view = row({}, { ...facts, model: "Local coder" });
    expect(view.container.textContent).not.toMatch(/Standard|Boost|Max/);
  });
});

describe("PhoneMetaRow bottom edge (N4)", () => {
  test("the row clears the home indicator and drops that padding while the keyboard is open", () => {
    const view = render(<PhoneMetaRow facts={facts} mode="ask" onMode={() => {}} workerLocked={false} onWorker={() => {}} />);
    const cls = (view.container.querySelector("[data-slot=phone-meta]") as HTMLElement).className;
    expect(cls).toContain("env(safe-area-inset-bottom");
    expect(cls).toContain("data-keyboard=open");
  });
});

describe("PhoneMetaRow triggers", () => {
  test("tapping the worker name asks the composer to open its picker; a locked worker still opens it (the sheet fixes the worker, model and effort stay editable)", () => {
    let taps = 0;
    const view = render(<PhoneMetaRow facts={facts} mode="ask" onMode={() => {}} workerLocked={false} onWorker={() => { taps += 1; }} />);
    fireEvent.click(view.getByRole("button", { name: /who answers/i }));
    expect(taps).toBe(1);
    view.rerender(<PhoneMetaRow facts={facts} mode="ask" onMode={() => {}} workerLocked onWorker={() => { taps += 1; }} />);
    fireEvent.click(view.getByRole("button", { name: /who answers/i }));
    expect(taps).toBe(2);
    expect(view.container.querySelector("[data-fact=model]")?.textContent).toBe("Codex");
  });
  test("the mode chooser offers the composer's own modes and reports the pick", () => {
    const picked: string[] = [];
    const view = render(<PhoneMetaRow facts={facts} mode="ask" onMode={(mode) => picked.push(mode)} workerLocked={false} onWorker={() => {}} />);
    const trigger = view.getByRole("button", { name: /session mode/i });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(view.getByRole("menuitemradio", { name: /^Plan/ }));
    expect(picked).toEqual(["plan"]);
  });
});

describe("ChatWorkspaceFooter on a phone", () => {
  const person = { id: "p1" } as unknown as Roster;
  beforeEach(() => {
    codeApi.view = (async () => ({ session: { id: "s1", mode: "ask", changes: { files: 3, additions: 1, deletions: 0 }, repo: { kind: "hub_folder", path: "projects/bramble-notes" }, agent_kind: "codex" } })) as never;
    codeApi.context = (async () => ({ used_tokens: 10, window_tokens: 100, source: "engine" })) as never;
  });
  const modeCalls: unknown[][] = [];
  beforeEach(() => { modeCalls.length = 0; codeApi.setMode = (async (...args: unknown[]) => { modeCalls.push(args); return {}; }) as never; });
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
  test("the worker tap opens the composer's picker and the mode chooser sets the composer's mode", async () => {
    const view = mount(true, true);
    await waitFor(() => expect(view.container.querySelector("[data-slot=phone-meta-row]")).not.toBeNull());
    fireEvent.click(await view.findByRole("button", { name: /who answers/i }));
    expect(takeMenuRequest()).toBe(1);
    fireEvent.pointerDown(view.getByRole("button", { name: /session mode/i }), { button: 0, ctrlKey: false });
    fireEvent.click(await view.findByRole("menuitemradio", { name: /^Plan/ }));
    await waitFor(() => expect(getPick().permission).toBe("plan"));
    expect(modeCalls).toEqual([["s1", "plan", false]]);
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
  test("N3: desktop shows the mode once at most: neither a mode line above the footer nor a permission fact inside it (the composer's own pill owns it)", async () => {
    const view = mount(true, false);
    await waitFor(() => expect(view.container.querySelector("[data-slot=status-footer]")).not.toBeNull());
    expect(view.container.querySelector("[data-slot=chat-workspace-mode]")).toBeNull();
    expect(view.container.querySelector("[data-slot=status-footer] [data-fact=permission]")).toBeNull();
    expect(view.container.textContent ?? "").not.toContain("Asks first");
  });
});

describe("ChatWorkspaceFooter on desktop", () => {
  test("neither a coding nor a coding-off person gets a mode control here (the composer's pill is the one)", async () => {
    const person = { id: "p1" } as unknown as Roster;
    codeApi.view = (async () => ({ session: { id: "s1", mode: "ask", changes: { files: 3, additions: 1, deletions: 0 }, repo: { kind: "hub_folder", path: "projects/bramble-notes" }, agent_kind: "codex" } })) as never;
    codeApi.context = (async () => ({ used_tokens: 10, window_tokens: 100, source: "engine" })) as never;
    for (const allowed of [true, false]) {
      window.matchMedia = media(false);
      api.codingAccess = (async () => ({ allowed, can_create: allowed })) as never;
      setChatWorkspace("s1", "c1");
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={person}><ChatAgeBandContext.Provider value="adult"><ChatWorkspaceFooter /></ChatAgeBandContext.Provider></WakeWordPersonContext.Provider></QueryClientProvider>);
      await waitFor(() => expect(view.container.querySelector("[data-slot=status-footer]")).not.toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(view.queryByRole("button", { name: /session mode/i })).toBeNull();
      cleanup();
    }
  });
});

describe("ChatWorkspaceFooter mode reaches the hub", () => {
  const person = { id: "p1" } as unknown as Roster;
  const calls: unknown[][] = [];
  beforeEach(() => {
    calls.length = 0;
    codeApi.setMode = (async (...args: unknown[]) => { calls.push(args); return {}; }) as never;
    codeApi.view = (async () => ({ session: { id: "s1", mode: "ask", changes: { files: 1, additions: 1, deletions: 0 }, repo: { kind: "hub_folder", path: "projects/bramble-notes" }, agent_kind: "codex" } })) as never;
    codeApi.context = (async () => ({ used_tokens: 10, window_tokens: 100, source: "engine" })) as never;
    window.matchMedia = media(true);
    api.codingAccess = (async () => ({ allowed: true, can_create: true })) as never;
    setChatWorkspace("s1", "c1");
  });
  const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><WakeWordPersonContext.Provider value={person}><ChatAgeBandContext.Provider value="adult"><ChatWorkspaceFooter /></ChatAgeBandContext.Provider></WakeWordPersonContext.Provider></QueryClientProvider>);
  test("Auto-accept edits asks for the hub's second yes, then sends the confirmed mode", async () => {
    const view = mount();
    await waitFor(() => expect(view.container.querySelector("[data-slot=phone-meta-row]")).not.toBeNull());
    fireEvent.pointerDown(view.getByRole("button", { name: /session mode/i }), { button: 0, ctrlKey: false });
    fireEvent.click(await view.findByRole("menuitemradio", { name: /Auto-accept edits/ }));
    expect(calls).toEqual([]);
    fireEvent.click(await view.findByRole("button", { name: "Allow" }));
    await waitFor(() => expect(calls).toEqual([["s1", "auto_edit", true]]));
    await waitFor(() => expect(getPick().permission).toBe("auto_edit"));
  });
  test("a mode the hub refuses leaves the pick alone", async () => {
    codeApi.setMode = (async () => { throw new Error("no"); }) as never;
    const view = mount();
    await waitFor(() => expect(view.container.querySelector("[data-slot=phone-meta-row]")).not.toBeNull());
    fireEvent.pointerDown(view.getByRole("button", { name: /session mode/i }), { button: 0, ctrlKey: false });
    fireEvent.click(await view.findByRole("menuitemradio", { name: /^Plan/ }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(getPick().permission).toBe("ask");
  });
  test("the activity fact shares the status row with the facts, and the worker name is in the UI face", () => {
    const view = render(<PhoneMetaRow facts={facts} mode="ask" onMode={() => {}} workerLocked={false} onWorker={() => {}} activity="Working 1:41" />);
    const row = view.container.querySelector("[data-slot=phone-meta-row]")!;
    expect(row.querySelector("[data-fact=activity]")?.textContent).toBe("Working 1:41");
    expect(row.querySelector("[data-fact=model]")?.className).not.toMatch(/font-mono/);
  });
});

describe("S2: Level on a phone for a local-coder session", () => {
  const person = { id: "p1" } as unknown as Roster;
  const calls: unknown[][] = [];
  const realTiers = codeApi.tiers; const realSetTier = codeApi.setTier;
  afterEach(() => { codeApi.tiers = realTiers; codeApi.setTier = realSetTier; });
  const mount = (agent: string, tiers: string[]) => {
    calls.length = 0;
    codeApi.view = (async () => ({ session: { id: "s1", mode: "ask", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, repo: { kind: "hub_folder", path: "projects/bramble-notes" }, agent_kind: agent } })) as never;
    codeApi.context = (async () => ({ used_tokens: 10, window_tokens: 100, source: "engine" })) as never;
    codeApi.tiers = (async () => ({ tiers, last: "standard" })) as never;
    codeApi.setTier = (async (...args: unknown[]) => { calls.push(args); return {}; }) as never;
    window.matchMedia = media(true);
    api.codingAccess = (async () => ({ allowed: true, can_create: true })) as never;
    setChatWorkspace("s1", "c1");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={person}><ChatAgeBandContext.Provider value="adult"><ChatWorkspaceFooter /></ChatAgeBandContext.Provider></WakeWordPersonContext.Provider></QueryClientProvider>);
  };
  test("the meta row has a Level control with the levels the hub offers, and a pick reaches the session", async () => {
    const view = mount("local", ["standard", "boost"]);
    const level = await waitFor(() => { const el = view.container.querySelector("[data-slot=phone-meta] [data-fact=level]"); if (!el) throw new Error("no level"); return el; });
    expect(level.textContent).toContain("Standard");
    fireEvent.pointerDown(level.querySelector("button")!, { button: 0, ctrlKey: false });
    expect(view.queryByRole("menuitemradio", { name: /Max/ })).toBeNull();
    fireEvent.click(await view.findByRole("menuitemradio", { name: /Boost/ }));
    await waitFor(() => expect(calls).toEqual([["s1", "boost"]]));
  });
  test("one level on offer, or an outside agent, shows no Level control", async () => {
    const one = mount("local", ["standard"]);
    await waitFor(() => expect(one.container.querySelector("[data-slot=phone-meta-row]")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 30));
    expect(one.container.querySelector("[data-fact=level]")).toBeNull();
    cleanup();
    const outside = mount("codex", ["standard", "boost"]);
    await waitFor(() => expect(outside.container.querySelector("[data-slot=phone-meta-row]")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 30));
    expect(outside.container.querySelector("[data-fact=level]")).toBeNull();
  });
});
