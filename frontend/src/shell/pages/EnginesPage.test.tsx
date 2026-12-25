import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { EnginesConsole } from "@/shell/pages/EnginesPage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { EnginesOverview, EnginesHealth, StackRoleInfo, StackEngineInfo, StackHealthItem, Roster } from "@/lib/api";

afterEach(() => {
  cleanup();
});

function makeRole(overrides: Partial<StackRoleInfo> = {}): StackRoleInfo {
  return {
    id: "chat",
    label: "Chat",
    wire: "chat",
    residency: "resident",
    endpoints: ["/v1/chat/completions"],
    quality: ["everyday"],
    sharesModelWith: null,
    state: { state: "ready", since: "2026-09-21T00:00:00Z" },
    reason: null,
    model: { id: "qwen3-8b-instruct", sizeBytes: null, measuredFootprintBytes: null, measuredContextLength: null, estimated: true },
    check: { state: "passed", at: "2026-09-21T00:00:00Z", reason: null, stale: false },
    ...overrides,
  } as StackRoleInfo;
}

function makePerson(overrides: Partial<Roster> = {}): Roster {
  return {
    id: "person-abc123",
    display_name: "Nova",
    nickname: null,
    role: "owner",
    avatar_seed: "person-abc123",
    source: "hub",
    local_only: false,
    created_at: "2026-09-04T00:00:00.000Z",
    updated_at: "2026-09-04T00:00:00.000Z",
    deleted_at: null,
    enabled: true,
    guest_expires_at: null,
    controls: null,
    memorialized_at: null,
    hlc: "1788000000000:0:test",
    hasSecret: true,
    ...overrides,
  } as Roster;
}

function makeEngine(overrides: Partial<StackEngineInfo> = {}): StackEngineInfo {
  return {
    id: "llama-server",
    name: "llama-server",
    label: "llama.cpp server",
    platform: "darwin",
    arch: "arm64",
    verified: true,
    installed: true,
    matchesThisMachine: true,
    running: "b10797",
    currentTag: "b10797",
    newestTag: "b10797",
    current: true,
    notCurrent: false,
    needsRestart: false,
    state: "current",
    stateReason: null,
    directory: "/opt/maipai/stack/engines/llama-server",
    roleState: "ready",
    roleReason: null,
    ...overrides,
  } as StackEngineInfo;
}

function makeHealthItem(overrides: Partial<StackHealthItem> = {}): StackHealthItem {
  return {
    code: "engine.crashed.chat",
    severity: "critical",
    title: "The chat engine crashed",
    text: "It stopped responding.",
    since: "2026-09-21T00:00:00.000Z",
    cause: "out of memory",
    ...overrides,
  } as StackHealthItem;
}

/** The roles' API addresses and the Stop and Restart buttons sit behind one "Details" fold (UI-U6); tests that read them open it first. */
const openAddresses = () => fireEvent.click(within(document.body).getByRole("button", { name: "Details" }));

function mockEnginesFetch(overview: EnginesOverview, health: EnginesHealth) {
  const originalFetch = globalThis.fetch;
  const fetchMock = mock((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    if (url.includes("/api/engines/health")) return Promise.resolve(Response.json(health));
    if (/\/api\/engines\/[^/]+\/(install|start|stop|restart)(?:\?|$)/.test(url)) return Promise.resolve(Response.json({ ok: true }));
    if (url.includes("/api/engines")) return Promise.resolve(Response.json(overview));
    if (url.includes("/api/settings/registry")) return Promise.resolve(Response.json([]));
    if (url.includes("/api/settings")) return Promise.resolve(Response.json([]));
    return Promise.resolve(new Response("{}", { status: 200 }));
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return { fetchMock, restore: () => { globalThis.fetch = originalFetch; } };
}

describe("EnginesConsole (the engines section of Home settings, ENGINES-AI-01)", () => {
  test("no Stack configured: the honest empty state, never an error", async () => {
    const { restore } = mockEnginesFetch({ configured: false, roles: [], engines: [], budget: null }, { configured: false, health: [] });
    try {
      renderWithQueryClient(<EnginesConsole person={makePerson()} />);
      await waitFor(() => expect(document.body.textContent).toContain("No Stack configured"));
      expect(document.body.textContent).not.toContain("Could not load engines.");
    } finally {
      restore();
    }
  });

  test("a newer upstream release shows on the engine row, and no line when none is known (ENGINE-UPDATE-01)", async () => {
    const { restore } = mockEnginesFetch(
      { configured: true, roles: [], engines: [makeEngine({ label: "llama.cpp server", currentTag: "b10797", state: "current", update: { newest: "b10900", since: "2026-11-19T00:00:00Z" } })], budget: null },
      { configured: true, health: [] },
    );
    try {
      renderWithQueryClient(<EnginesConsole person={makePerson()} />);
      await waitFor(() => expect(document.body.textContent).toContain("Newer release b10900 found"));
      expect(document.body.textContent).not.toContain("Current");
    } finally { restore(); }
  });
  test("a configured Stack: engines in view, the roles' API addresses behind a fold, and no health table", async () => {
    const { restore } = mockEnginesFetch(
      {
        configured: true,
        roles: [makeRole({ label: "Chat", state: { state: "ready", since: "2026-09-21T00:00:00Z" }, model: { id: "qwen3-8b-instruct", sizeBytes: null, measuredFootprintBytes: null, measuredContextLength: null, estimated: true } })],
        engines: [makeEngine({ label: "llama.cpp server", currentTag: "b10797", state: "current" })],
        budget: { totalMemoryBytes: 1, capBytes: 1, freeMemoryBytes: 1, availablePercent: 50, pressure: "normal", memoryReadingDegraded: false, loaded: [], queue: [] },
      },
      { configured: true, health: [makeHealthItem({ title: "The chat engine crashed", severity: "critical" })] },
    );
    try {
      renderWithQueryClient(<EnginesConsole person={makePerson()} />);
      await waitFor(() => expect(document.body.textContent).toContain("llama.cpp server"));
      expect(document.body.textContent).toContain("Version b10797");
      expect(document.body.textContent).toContain("Running");
      expect(document.body.textContent).not.toContain("qwen3-8b-instruct");
      expect(document.body.textContent).not.toContain("The chat engine crashed");
      expect(document.body.textContent).not.toContain("No Stack configured");
      expect(document.body.textContent).not.toContain("Employee Data Table");
      expect(document.querySelectorAll('[data-slot="data-table"]').length).toBe(0);
      openAddresses();
      await waitFor(() => expect(document.body.textContent).toContain("qwen3-8b-instruct"));
      expect(document.body.textContent).toContain("Ready");
      expect(document.querySelectorAll('[data-slot="data-table"]').length).toBe(1);
      expect(within(document.body).getByRole("button", { name: "Stop llama.cpp server" })).toBeTruthy();
      expect(within(document.body).getByRole("button", { name: "Restart llama.cpp server" })).toBeTruthy();
    } finally {
      restore();
    }
  });

  test("role sorting is page-controlled and adds no fetch", async () => {
    const { fetchMock, restore } = mockEnginesFetch(
      {
        configured: true,
        roles: [makeRole({ label: "Embedding" }), makeRole({ id: "chat", label: "Chat" })],
        engines: [],
        budget: null,
      },
      { configured: true, health: [] },
    );
    try {
      const view = renderWithQueryClient(<EnginesConsole person={makePerson()} />);
      await waitFor(() => expect(within(document.body).getByRole("button", { name: "Details" })).toBeTruthy());
      openAddresses();
      await waitFor(() => expect(document.body.textContent).toContain("Embedding"));
      const roleTable = view.container.querySelector<HTMLElement>("[aria-label='Engine roles']")!;
      const headerRow = roleTable.querySelector<HTMLElement>("[data-slot='data-table-header-row']")!;
      const roleHeader = within(headerRow).getByRole("columnheader", { name: "Role" });
      expect(roleHeader.getAttribute("aria-sort")).toBe("none");
      fireEvent.click(within(roleHeader).getByRole("button", { name: "Sort by Role" }));
      expect(roleHeader.getAttribute("aria-sort")).toBe("ascending");
      const bodyRows = Array.from(roleTable.querySelectorAll("[data-slot='data-table-body'] [data-slot='data-table-row']"));
      expect(bodyRows[0]?.textContent).toContain("Chat");
      const overviewReads = fetchMock.mock.calls.filter(([input]) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        return url.endsWith("/api/engines");
      });
      expect(overviewReads).toHaveLength(1);
    } finally {
      restore();
    }
  });

  test("the engines console reads only the engines overview, never the health list", async () => {
    const { fetchMock, restore } = mockEnginesFetch(
      { configured: true, roles: [makeRole()], engines: [makeEngine()], budget: { totalMemoryBytes: 1, capBytes: 1, freeMemoryBytes: 1, availablePercent: 90, pressure: "normal", memoryReadingDegraded: false, loaded: [], queue: [] } },
      { configured: true, health: [makeHealthItem({ title: "The chat engine crashed" })] },
    );
    try {
      renderWithQueryClient(<EnginesConsole person={makePerson()} />);
      await waitFor(() => expect(within(document.body).getByRole("button", { name: "Details" })).toBeTruthy());
      const urls = fetchMock.mock.calls.map(([input]) => (typeof input === "string" ? input : input instanceof Request ? input.url : input.toString()));
      expect(urls.some((url) => url.includes("/api/engines/health"))).toBe(false);
    } finally {
      restore();
    }
  });

  // A review finding: the status derivation used to string-match
  // stateReason === "newer installed" instead of reading needsRestart
  // directly - the two fields can disagree, and a real engine reporting
  // needsRestart:true with a state of "current" (mid-transition) must
  // still read "Needs restart", not fall through as if nothing needed
  // attention.
  test("an engine needing a restart reads 'Needs restart' even when its own state says current", async () => {
    const { restore } = mockEnginesFetch(
      {
        configured: true,
        roles: [],
        engines: [makeEngine({ label: "llama.cpp server", state: "current", needsRestart: true, stateReason: null })],
        budget: { totalMemoryBytes: 1, capBytes: 1, freeMemoryBytes: 1, availablePercent: 50, pressure: "normal", memoryReadingDegraded: false, loaded: [], queue: [] },
      },
      { configured: true, health: [] },
    );
    try {
      renderWithQueryClient(<EnginesConsole person={makePerson()} />);
      await waitFor(() => expect(document.body.textContent).toContain("llama.cpp server"));
      expect(document.body.textContent).toContain("Needs restart");
      expect(document.body.textContent).not.toContain("Update available");
    } finally {
      restore();
    }
  });

  test("a failed fetch shows an error and a retry button, never a stuck loading state", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock(() => Promise.resolve(new Response(JSON.stringify({ error: "Something broke" }), { status: 500 }))) as unknown as typeof fetch;
    try {
      renderWithQueryClient(<EnginesConsole person={makePerson()} />);
      await waitFor(() => expect(document.body.textContent).toContain("Something broke"));
      expect(document.body.textContent).toContain("Try again");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("a non-admin sees the denied message and never fetches engines", async () => {
    const { fetchMock, restore } = mockEnginesFetch({ configured: true, roles: [], engines: [], budget: null }, { configured: true, health: [] });
    try {
      renderWithQueryClient(<EnginesConsole person={makePerson({ role: "adult" })} />);
      await waitFor(() => expect(document.body.textContent).toContain("Only an owner or admin can manage engines."));
      // Only the engine routes count: a request another file left in flight can land on this global mock.
      const engineCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes("/api/engines"));
      expect(engineCalls).toHaveLength(0);
      expect(document.body.querySelector('[data-slot="data-table"]')).toBeNull();
    } finally {
      restore();
    }
  });

  // The generic remote-engine settings (where, name, ports, away) are the section's own card now; the section test
  // (EnginesAiSection.test.tsx) checks them in place, with the console beneath them.

  test("engine cards say Running, Stopped, Not installed or Needs restart and offer the one next step (UI-U6)", async () => {
    const engines = [
      makeEngine({ id: "engine-to-install", name: "real-install-name", label: "Install display label", installed: false, running: null, currentTag: null }),
      makeEngine({ id: "engine-stopped", name: "real-stopped-name", label: "Stopped display label", installed: true, running: null }),
      makeEngine({ id: "engine-running", name: "real-running-name", label: "Running display label", installed: true, running: "pid-123" }),
      makeEngine({ id: "engine-restart", name: "real-restart-name", label: "Restart display label", installed: true, running: "pid-9", needsRestart: true }),
    ];
    const { fetchMock, restore } = mockEnginesFetch({ configured: true, roles: [], engines, budget: null }, { configured: true, health: [] });
    const overviewReads = () => fetchMock.mock.calls.filter(([input]) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
      return url.includes("/api/engines") && !url.includes("/health") && !/\/api\/engines\/[^/]+\/(install|start|stop|restart)/.test(url);
    }).length;
    try {
      renderWithQueryClient(<EnginesConsole person={makePerson()} />);
      const card = (label: string) => Array.from(document.querySelectorAll<HTMLElement>("section[data-status-kind]")).find((one) => one.textContent?.includes(label))!;
      await waitFor(() => expect(document.body.textContent).toContain("Install display label"));
      expect(card("Install display label").textContent).toContain("Not installed");
      expect(card("Stopped display label").textContent).toContain("Stopped");
      expect(card("Running display label").textContent).toContain("Running");
      expect(card("Restart display label").textContent).toContain("Needs restart");
      expect(within(card("Running display label")).queryByRole("button")).toBeNull();

      const perform = async (label: string, button: string, name: string, action: string) => {
        const before = overviewReads();
        fireEvent.click(within(card(label)).getByRole("button", { name: button }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining(`/api/engines/${name}/${action}`), expect.objectContaining({ method: "POST" })));
        await waitFor(() => expect(overviewReads()).toBeGreaterThan(before));
      };
      await perform("Install display label", "Install", "real-install-name", "install");
      await perform("Stopped display label", "Start", "real-stopped-name", "start");
      await perform("Restart display label", "Restart", "real-restart-name", "restart");

      openAddresses();
      fireEvent.click(await within(document.body).findByRole("button", { name: "Stop Running display label" }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/engines/real-running-name/stop"), expect.objectContaining({ method: "POST" })));
      fireEvent.click(within(document.body).getByRole("button", { name: "Restart Running display label" }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/engines/real-running-name/restart"), expect.objectContaining({ method: "POST" })));
    } finally {
      restore();
    }
  });

  describe("Check the engine is ready (OPS-09)", () => {
    const readiness = (body: unknown) => {
      const mocked = mockEnginesFetch({ configured: true, roles: [], engines: [], budget: null }, { configured: true, health: [] });
      const inner = globalThis.fetch;
      globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        if (url.includes("/api/updates/stack/readiness-check")) return Promise.resolve(Response.json(body));
        return (inner as typeof fetch)(input, init);
      }) as unknown as typeof fetch;
      return mocked;
    };
    const run = { at: "2026-12-25T00:00:00Z", ok: true, reason: null, port_notes: [] as string[] };

    test("a proven engine says it answered a structured request", async () => {
      const { restore } = readiness({ ...run, structured_output: "ready", structured_reason: null });
      try {
        const view = renderWithQueryClient(<EnginesConsole person={makePerson()} />);
        fireEvent.click(await view.findByRole("button", { name: "Check the engine is ready" }));
        expect(await view.findByText("The engine answered a structured request correctly.")).toBeTruthy();
      } finally { restore(); }
    });

    test("an engine that cannot answer a schema shows the reason and any port note", async () => {
      const { restore } = readiness({ ...run, structured_output: "not_structured", structured_reason: "The AI engine answered a structured request with text that is not valid JSON.", port_notes: ["Port 8791 is held by another program."] });
      try {
        const view = renderWithQueryClient(<EnginesConsole person={makePerson()} />);
        fireEvent.click(await view.findByRole("button", { name: "Check the engine is ready" }));
        expect(await view.findByText("The AI engine answered a structured request with text that is not valid JSON.")).toBeTruthy();
        expect(view.getByText("Port 8791 is held by another program.")).toBeTruthy();
        expect(view.container.querySelector('[data-status-kind="problem"]')).toBeTruthy();
      } finally { restore(); }
    });
  });

  describe("Check the connection (UI-U6)", () => {
    const check = (hops: Array<{ id: number; pass: boolean; detail?: string; fix: string }> | "fail") => {
      const mocked = mockEnginesFetch({ configured: true, roles: [], engines: [], budget: null }, { configured: true, health: [] });
      const inner = globalThis.fetch;
      globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        if (url.includes("/api/engines/connection-check")) return Promise.resolve(hops === "fail" ? Response.json({ error: "The engine computer did not answer." }, { status: 502 }) : Response.json({ hops }));
        return (inner as typeof fetch)(input, init);
      }) as unknown as typeof fetch;
      return mocked;
    };

    test("each step reads as a sentence, a failure names the fix, and no PASS, FAIL or dash shows", async () => {
      const { restore } = check([{ id: 1, pass: true, fix: "none" }, { id: 2, pass: false, detail: "x", fix: "y" }, { id: 3, pass: false, fix: "z" }]);
      try {
        const view = renderWithQueryClient(<EnginesConsole person={makePerson()} />);
        fireEvent.click(await view.findByRole("button", { name: "Check the connection" }));
        expect(await view.findByText("Step 1 worked.")).toBeTruthy();
        expect(view.getByText("Step 2 did not work: x. To fix it: y.")).toBeTruthy();
        expect(view.getByText("Step 3 did not work. To fix it: z.")).toBeTruthy();
        expect(view.container.textContent).not.toMatch(/PASS|FAIL|\u2014/);
      } finally { restore(); }
    });

    test("the button keeps its normal width and a failed check is a problem card with Try again", async () => {
      const { restore } = check("fail");
      try {
        const view = renderWithQueryClient(<EnginesConsole person={makePerson()} />);
        const button = await view.findByRole("button", { name: "Check the connection" });
        expect(button.parentElement?.className).toContain("flex");
        fireEvent.click(button);
        expect(await view.findByText("That did not work")).toBeTruthy();
        expect(view.container.querySelector('[data-status-kind="problem"]')).toBeTruthy();
        expect(view.container.querySelector("p[role=alert]")).toBeNull();
        expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
      } finally { restore(); }
    });
  });
});
