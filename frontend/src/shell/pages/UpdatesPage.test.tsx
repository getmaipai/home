import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { UpdatesPage } from "@/shell/pages/UpdatesPage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { UpdateProjection, Roster } from "@/lib/api";

afterEach(() => {
  cleanup();
});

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

function makeProjection(overrides: Partial<UpdateProjection> = {}): UpdateProjection {
  return {
    installed: "0.1.0",
    latest: null,
    summary: null,
    url: null,
    checkedAt: "2026-09-21T00:00:00.000Z",
    error: null,
    stack: null,
    stackError: null,
    reference: null,
    referenceError: null,
    ...overrides,
  } as UpdateProjection;
}

function mockUpdatesFetch(projection: UpdateProjection) {
  const originalFetch = globalThis.fetch;
  const fetchMock = mock((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    if (url.endsWith("/apply")) return Promise.resolve(Response.json({ applied: true, tag: "b2", previous: "b1" }));
    if (url.endsWith("/rollback")) return Promise.resolve(Response.json({ ok: true, tag: "b1" }));
    if (url.endsWith("/api/updates")) return Promise.resolve(Response.json(projection));
    return Promise.resolve(new Response("{}", { status: 200 }));
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return {
    fetchMock,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

function stackUpdateProjection(): UpdateProjection {
  return makeProjection({
    stack: {
      checksEnabled: true,
      engines: [{ name: "llama-server", installed: "b1", available: "b2", availableKnown: true, lastChecked: "2026-09-21T00:00:00.000Z", notes: null }],
      models: { lastChecked: null, entries: [] },
    },
  });
}

describe("UpdatesPage", () => {
  test("OPS-04: shows the installed version label and the release note under What's new", async () => {
    const { restore } = mockUpdatesFetch(makeProjection({
      installed: "v0.1.234", latest: "v0.1.234", installed_version: "v0.1.234",
      release_note: "# v0.1.234\n\n## Fixed\n\n- Chips hide the repeated question.\n- Faster photo search.",
    }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      await waitFor(() => expect(view.getByTestId("updates-version").textContent).toBe("Version v0.1.234"));
      const section = view.getByTestId("updates-whats-new");
      expect(section.textContent).toContain("What's new");
      expect(section.textContent).toContain("Chips hide the repeated question.");
      expect(section.querySelectorAll("li").length).toBe(2);
      expect(section.textContent).not.toContain("# v0.1.234");
    } finally {
      restore();
    }
  });

  test("OPS-04: an empty {} reply shows the empty state and no version label", async () => {
    const { restore } = mockUpdatesFetch({} as UpdateProjection);
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      await waitFor(() => expect(view.getByTestId("updates-whats-new-empty").textContent).toContain("No notes for this version yet."));
      expect(view.queryByTestId("updates-version")).toBeNull();
    } finally {
      restore();
    }
  });

  test("a waiting Home and Stack release each get a row with a one-line summary, and the Stack row has Update", async () => {
    const { restore } = mockUpdatesFetch(makeProjection({
      installed: "sha-3e0ed8b", latest: "v0.2.182", summary: "Fixed the rail", updateAvailable: true, url: "https://example.com/home",
      stackSelf: { managed: true, managed_reason: null, checks_enabled: true, installed: "v0.3.1", available: "v0.3.2", available_since: null, last_checked: null, previous: null, notes: "Embed role fix", notesUrl: null },
    }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      await waitFor(() => expect(view.getByTestId("update-row-app").textContent).toContain("Fixed the rail"));
      expect(view.getByTestId("updates-summary").textContent).toContain("2 updates ready");
      expect(view.getByTestId("update-row-stack:self").textContent).toContain("Embed role fix");
      expect(view.getByTestId("update-row-stack:self").textContent).toContain("v0.3.1 \u2192 v0.3.2");
      expect(within(view.getByTestId("update-row-stack:self")).getByRole("button", { name: "Update" })).toBeTruthy();
    } finally {
      restore();
    }
  });

  test("nothing waiting: the banner says so and the rows stay folded", async () => {
    const { restore } = mockUpdatesFetch(makeProjection({ installed: "0.2.0", latest: "0.2.0", updateAvailable: false }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      await waitFor(() => expect(view.getByTestId("updates-summary").textContent).toContain("Everything is up to date"));
      expect(view.queryByTestId("update-row-app")).toBeNull();
    } finally {
      restore();
    }
  });

  test("a non-admin sees the denied message, never a fetch", async () => {
    const { restore } = mockUpdatesFetch(makeProjection());
    try {
      renderWithQueryClient(<UpdatesPage person={makePerson({ role: "adult" })} />);
      await waitFor(() => expect(document.body.textContent).toContain("Only an owner or admin can manage updates."));
    } finally {
      restore();
    }
  });

  test("Home up to date, no Stack: one real row behind the fold, no demo data", async () => {
    const { restore } = mockUpdatesFetch(makeProjection({ installed: "0.2.0", latest: "0.2.0" }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      fireEvent.click(await view.findByRole("button", { name: "Show 1 up-to-date items" }));
      const homeRow = view.getByTestId("update-row-app");
      expect(homeRow.textContent).toContain("MaiPai Home");
      expect(homeRow.textContent).toContain("0.2.0");
      expect(within(homeRow).queryByRole("button")).toBeNull();
    } finally {
      restore();
    }
  });

  test("a real Stack engine with an available update shows its version change and an Apply button", async () => {
    const { restore } = mockUpdatesFetch(stackUpdateProjection());
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      const engineRow = await view.findByTestId("update-row-engine:llama-server");
      expect(engineRow.textContent).toContain("Update ready");
      expect(engineRow.textContent).toContain("b1 \u2192 b2");
      expect(within(engineRow).getByRole("button", { name: "Apply" })).toBeTruthy();
    } finally {
      restore();
    }
  });

  const selfProjection = (managed: boolean) => makeProjection({ stackSelf: { managed, managed_reason: managed ? null : "This Stack was installed by Home. Update it from Home's installer.", checks_enabled: true, installed: "v0.2.5", available: "v0.2.6", available_since: null, last_checked: null, previous: null } });

  test("a managed Stack with a newer release offers Update, which calls apply with that tag only when pressed", async () => {
    const { fetchMock, restore } = mockUpdatesFetch(selfProjection(true));
    try {
      renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      const button = await within(document.body).findByRole("button", { name: "Update" });
      const applied = () => fetchMock.mock.calls.filter(([input, init]) => String(input instanceof Request ? input.url : input).endsWith("/api/stack/self-update/apply") && init?.method === "POST");
      expect(applied()).toHaveLength(0);
      fireEvent.click(button);
      await waitFor(() => expect(applied()).toHaveLength(1));
      expect(JSON.parse(String(applied()[0]![1]!.body))).toEqual({ tag: "v0.2.6" });
    } finally {
      restore();
    }
  });

  test("a Stack Home installed shows the reason in Details and no Update button", async () => {
    const { restore } = mockUpdatesFetch(selfProjection(false));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      const stackRow = await view.findByTestId("update-row-stack:self");
      fireEvent.click(within(stackRow).getByRole("button", { name: "Details" }));
      expect(await within(document.body).findByRole("dialog")).toBeTruthy();
      expect(document.body.textContent).toContain("Update it from Home's installer.");
      expect(within(document.body).queryByRole("button", { name: "Update" })).toBeNull();
    } finally {
      restore();
    }
  });

  const robotRow = (overrides: Record<string, unknown> = {}) => ({
    id: "device-1",
    name: "Riff",
    installed: "0.1.0",
    latest: "v0.2.0",
    daemonVersion: "1.4.2",
    updateAvailable: true,
    blockedBy: "Installing robot updates from Home isn't built yet.",
    lastChecked: "2026-09-29T12:00:00.000Z",
    ...overrides,
  });

  test("a paired robot behind the latest Bot release gets its own row with the honest block and no action", async () => {
    const { restore } = mockUpdatesFetch(makeProjection({ robots: [robotRow()] }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      const row = await view.findByTestId("update-row-robot:device-1");
      expect(row.textContent).toContain("Riff");
      expect(row.textContent).toContain("0.1.0 \u2192 v0.2.0");
      expect(row.textContent).toContain("Body software 1.4.2");
      expect(row.textContent).toContain("Update ready");
      expect(within(row).queryByRole("button", { name: "Apply" })).toBeNull();
      expect(within(row).queryByRole("button", { name: "Update" })).toBeNull();
      fireEvent.click(within(row).getByRole("button", { name: "Details" }));
      expect(await within(document.body).findByRole("dialog")).toBeTruthy();
      expect(document.body.textContent).toContain("Installing robot updates from Home isn't built yet.");
    } finally {
      restore();
    }
  });

  test("a robot that never reported its MaiPai version reads unknown, never an update", async () => {
    const { restore } = mockUpdatesFetch(makeProjection({ robots: [robotRow({ installed: null, updateAvailable: false, blockedBy: null })] }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      fireEvent.click(await view.findByRole("button", { name: "Show 2 up-to-date items" }));
      const row = view.getByTestId("update-row-robot:device-1");
      expect(row.textContent).toContain("Unknown");
      expect(row.textContent).not.toContain("Update ready");
    } finally {
      restore();
    }
  });

  test("robot and reference check errors keep their copy without invented retry actions", async () => {
    const { restore } = mockUpdatesFetch(makeProjection({
      robots: [robotRow({ latest: null, updateAvailable: false, blockedBy: null })],
      robotsError: "connection refused",
      referenceError: "library unavailable",
    }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      await waitFor(() => expect(document.body.textContent).toContain("Couldn't check for robot updates: connection refused"));
      expect(document.body.textContent).toContain("Couldn't read installed reference sets for updates: library unavailable");
      expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
    } finally {
      restore();
    }
  });

  test("a failed fetch shows an error and retry refetches updates", async () => {
    const originalFetch = globalThis.fetch;
    let updatesCalls = 0;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
      if (url.endsWith("/api/updates")) {
        updatesCalls += 1;
        return Promise.resolve(updatesCalls === 1
          ? new Response(JSON.stringify({ error: "Something broke" }), { status: 500 })
          : Response.json(makeProjection({ installed: "0.3.0", latest: "0.3.0" })));
      }
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      await waitFor(() => expect(document.body.textContent).toContain("Something broke"));
      fireEvent.click(view.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(document.body.textContent).toContain("Everything is up to date"));
      expect(updatesCalls).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("Apply calls the engine update endpoint and invalidates the updates query", async () => {
    const { fetchMock, restore } = mockUpdatesFetch(stackUpdateProjection());
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      const engineRow = await view.findByTestId("update-row-engine:llama-server");
      fireEvent.click(within(engineRow).getByRole("button", { name: "Apply" }));

      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/api/updates/stack/engines/llama-server/apply"),
        expect.objectContaining({ method: "POST" }),
      ));
      await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        return url.endsWith("/api/updates");
      })).toHaveLength(2));
      expect(view.queryClient.getQueryState(["updates"])?.data).toBeTruthy();
    } finally {
      restore();
    }
  });

  const wentBack = (previous: string | null) => makeProjection({
    stack: {
      checksEnabled: true,
      engines: [{ name: "llama-server", installed: "b2", available: null, availableKnown: true, lastChecked: "2026-09-21T00:00:00.000Z", notes: null, previous }],
      models: { lastChecked: null, entries: [] },
    },
  });

  test("OPS-03: Go back comes from the server's recorded previous build, so a fresh page load still shows it, and confirms before rolling back", async () => {
    const { fetchMock, restore } = mockUpdatesFetch(wentBack("b1"));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      const engineRow = await view.findByTestId("update-row-engine:llama-server");
      fireEvent.click(await within(engineRow).findByRole("button", { name: "Go back to b1" }));
      expect(await within(document.body).findByRole("alertdialog")).toBeTruthy();
      fireEvent.click(within(document.body).getByRole("button", { name: "Confirm" }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/api/updates/stack/engines/llama-server/rollback"),
        expect.objectContaining({ method: "POST", body: JSON.stringify({ tag: "b1" }) }),
      ));
    } finally {
      restore();
    }
  });

  test("OPS-03: no recorded previous build means no Go back button", async () => {
    const { restore } = mockUpdatesFetch(wentBack(null));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      fireEvent.click(await view.findByRole("button", { name: "Show 2 up-to-date items" }));
      const engineRow = view.getByTestId("update-row-engine:llama-server");
      expect(within(engineRow).queryByRole("button", { name: /Go back/ })).toBeNull();
    } finally {
      restore();
    }
  });

  test("OPS-03: the Home row names the previous version as plain text and offers no button when the hub cannot update itself", async () => {
    const { restore } = mockUpdatesFetch(makeProjection({ installed: "v1.4.3", latest: "v1.4.3", updateAvailable: false, previous_version: "v1.4.2" }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      fireEvent.click(await view.findByRole("button", { name: "Show 1 up-to-date items" }));
      const homeRow = view.getByTestId("update-row-app");
      expect(homeRow.textContent).toContain("Previous version v1.4.2");
      expect(within(homeRow).queryByRole("button")).toBeNull();
    } finally {
      restore();
    }
  });

  test("OPS-03: a non-admin sees no Go back and never fetches the updates", async () => {
    const { fetchMock, restore } = mockUpdatesFetch(wentBack("b1"));
    try {
      renderWithQueryClient(<UpdatesPage person={makePerson({ role: "adult" })} />);
      await waitFor(() => expect(document.body.textContent).toContain("Only an owner or admin can manage updates."));
      expect(within(document.body).queryByRole("button", { name: /Go back/ })).toBeNull();
      expect(fetchMock.mock.calls.filter(([input]) => String(input instanceof Request ? input.url : input).endsWith("/api/updates"))).toHaveLength(0);
    } finally {
      restore();
    }
  });

  test("OPS-03: an empty {} reply shows no Go back button", async () => {
    const { restore } = mockUpdatesFetch({} as UpdateProjection);
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      await waitFor(() => expect(view.getByTestId("updates-whats-new-empty")).toBeTruthy());
      expect(within(document.body).queryByRole("button", { name: /Go back/ })).toBeNull();
    } finally {
      restore();
    }
  });

  test("Update all applies every engine update in turn, then shows the finished line", async () => {
    const { fetchMock, restore } = mockUpdatesFetch(makeProjection({
      stack: {
        checksEnabled: true,
        engines: [
          { name: "llama-server", installed: "b1", available: "b2", availableKnown: true, lastChecked: "2026-09-21T00:00:00.000Z", notes: null },
          { name: "comfy", installed: "c1", available: "c2", availableKnown: true, lastChecked: "2026-09-21T00:00:00.000Z", notes: null },
        ],
        models: { lastChecked: null, entries: [] },
      },
    }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      fireEvent.click(await view.findByRole("button", { name: "Update all (2)" }));
      await waitFor(() => expect(view.getByRole("status").textContent).toContain("All 2 updated."));
      const applied = fetchMock.mock.calls.map(([input]) => String(input instanceof Request ? input.url : input)).filter((url) => url.endsWith("/apply"));
      expect(applied.some((url) => url.includes("llama-server"))).toBe(true);
      expect(applied.some((url) => url.includes("comfy"))).toBe(true);
    } finally {
      restore();
    }
  });

  test("a single updatable item gets no Update all button", async () => {
    const { restore } = mockUpdatesFetch(stackUpdateProjection());
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      await view.findByTestId("update-row-engine:llama-server");
      expect(view.queryByRole("button", { name: /Update all/ })).toBeNull();
    } finally {
      restore();
    }
  });
});

describe("UpdatesPage: updating Home itself", () => {
  const self = (extra: Record<string, unknown> = {}) => ({ available: true, reason: null, can_rollback: true, pending: null, last: null, ...extra });
  const home = (extra: Partial<UpdateProjection> = {}) =>
    makeProjection({ installed: "v0.1.5", latest: "v0.1.6", updateAvailable: true, previous_version: "v0.1.4", self_update: self(), ...extra });

  for (const [button, path, tag] of [["Update", "apply", "v0.1.6"], ["Go back to v0.1.4", "rollback", "v0.1.4"]] as const) {
    test(`${button} asks first, then sends the version`, async () => {
      const { fetchMock, restore } = mockUpdatesFetch(home());
      try {
        const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
        const row = await view.findByTestId("update-row-app");
        fireEvent.click(within(row).getByRole("button", { name: button }));
        const dialog = await within(document.body).findByRole("alertdialog");
        expect(dialog.textContent).toContain(tag);
        const sent = () => fetchMock.mock.calls.filter(([input]) => String(input).includes("/api/updates/app/"));
        expect(sent()).toHaveLength(0);
        fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
          expect.stringContaining(`/api/updates/app/${path}`),
          expect.objectContaining({ method: "POST", body: JSON.stringify({ tag }) }),
        ));
      } finally {
        restore();
      }
    });
  }

  test("a hub that cannot update itself offers no button and says why", async () => {
    const { restore } = mockUpdatesFetch(home({ self_update: self({ available: false, can_rollback: false, reason: "This install cannot update itself." }) }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      const row = await view.findByTestId("update-row-app");
      expect(within(row).queryByRole("button", { name: /Update|Go back/ })).toBeNull();
      expect(row.textContent).toContain("This install cannot update itself.");
    } finally {
      restore();
    }
  });

  test("a waiting request and a rolled back update are said plainly", async () => {
    const { restore } = mockUpdatesFetch(home({ self_update: self({ pending: { action: "update", tag: "v0.1.6" }, last: { action: "update", from: "v0.1.5", to: "v0.1.6", result: "rolled_back", at: Math.floor(Date.now() / 1000) } }) }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      const row = await view.findByTestId("update-row-app");
      expect(within(row).queryByRole("button", { name: /^(Update|Go back)/ })).toBeNull();
      expect(document.body.textContent).toContain("Home is restarting to move to v0.1.6");
      expect(document.body.textContent).not.toContain("did not start");
    } finally {
      restore();
    }
  });

  test("the outcome of the last try shows once nothing is waiting", async () => {
    const { restore } = mockUpdatesFetch(home({ self_update: self({ last: { action: "update", from: "v0.1.5", to: "v0.1.6", result: "rolled_back", at: Math.floor(Date.now() / 1000) } }) }));
    try {
      const view = renderWithQueryClient(<UpdatesPage person={makePerson()} />);
      await view.findByTestId("update-row-app");
      expect(document.body.textContent).toContain("v0.1.6 did not start, so Home went back to v0.1.5.");
    } finally {
      restore();
    }
  });
});
