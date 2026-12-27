// terminal-row: the guardian-held terminal switch (coding.person.terminal) is reachable in the real Settings UI, per person.
// An adult sees their own switch on Chat > Coding; a teen or child with the Coding grant sees it read-only ("Set by a guardian"); an
// owner or admin turns it on for a minor from that person's access page. The server gate (guardianTerminalOn) is not touched here.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { SettingsAreaPage } from "@/shell/pages/settings/SettingsAreaPage";
import { PersonAccessEditor } from "@/apps/settings/PersonAccessEditor";
import { makePerson, mockHome, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";
import { minorVisibleSettingKeys } from "@maipai/home-backend/src/wire";
import type { PersonRosterEntry, Roster } from "@/lib/api";
import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

const terminalKey = {
  key: "coding.person.terminal", scope: "person", selector: "boolean", default: false, label: "Terminal",
  help: "Lets this child or teen open a terminal in their coding session and type commands. Adults always can.",
  level: "basic", lives_in: "person.coding", honoured_by: ["home"], control: { child: "guardian", teen: "guardian", adult: "self" },
} as unknown as SettingsKey;

// The group the terminal key lives in also holds an admin's limits for a person; the page must not draw those.
const sibling = { ...(terminalKey as unknown as Record<string, unknown>), key: "coding.person.max_sessions", label: "Max sessions", selector: "number", default: 3, control: undefined } as unknown as SettingsKey;

let fixture: HomeFixture | null = null;
afterEach(() => { cleanup(); fixture?.restore(); fixture = null; });

const isDisabled = (el: Element) => el.hasAttribute("disabled") || el.hasAttribute("data-disabled") || el.getAttribute("aria-disabled") === "true";

type Shown = { value: boolean; locked?: boolean; reason?: string };

/** The page's requests as the hub answers them: the real registry plus the terminal key, the person's Coding grant, and the row the hub sends. */
function openChatCoding(person: Roster, shown: Shown) {
  fixture = mockHome({ extraKeys: [terminalKey, sibling] });
  const inner = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/code/computers")) return Promise.resolve(Response.json([]));
    if (url.includes("/api/settings/api-keys")) return Promise.resolve(Response.json({ keys: [] }));
    if (url.endsWith("/api/settings/coding-access")) return Promise.resolve(Response.json({ allowed: true, can_create: true }));
    if (url.includes("/api/settings?scope=person")) {
      return (inner(input, init) as Promise<Response>).then(async (res) => {
        const rows = (await res.json()) as Array<Record<string, unknown>>;
        const row = { key: terminalKey.key, source: "default", label: terminalKey.label, help: terminalKey.help, level: "basic", secret: false, ...shown };
        return Response.json([...rows.filter((r) => r.key !== terminalKey.key), row]);
      });
    }
    return inner(input, init);
  }) as unknown as typeof fetch;
  const restore = fixture.restore;
  fixture = { ...fixture, restore: () => { globalThis.fetch = inner; restore(); } };
  const view = renderWithQueryClient(
    <MemoryRouter initialEntries={["/settings/chat?tab=coding"]}>
      <Routes><Route path="settings/:section?/:detailId?/:subId?" element={<SettingsAreaPage person={person} onPersonChange={() => {}} />} /></Routes>
    </MemoryRouter>,
  );
  return Object.assign(view, within(document.body));
}

describe("Chat > Coding draws the terminal row for each person", () => {
  test("an adult has their own working switch, and a change is sent for their own scope", async () => {
    const adult = makePerson("adult");
    const view = openChatCoding(adult, { value: false });
    const toggle = await view.findByRole("switch", { name: "Terminal" });
    expect(isDisabled(toggle)).toBe(false);
    expect(view.queryByText("Set by a guardian")).toBeNull();
    expect(view.queryByText("Max sessions")).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(fixture!.puts).toContainEqual({ scope: `person:${adult.id}`, key: "coding.person.terminal", value: true }));
  });

  test("a teen with the Coding grant sees the row read-only, with who sets it, and cannot send a change", async () => {
    const view = openChatCoding(makePerson("teen"), { value: false, locked: true });
    const toggle = await view.findByRole("switch", { name: "Terminal" });
    expect(isDisabled(toggle)).toBe(true);
    expect(view.getByText("Set by a guardian")).toBeTruthy();
    expect(view.queryByText("Max sessions")).toBeNull();
    fireEvent.click(toggle);
    expect(fixture!.puts.filter((p) => p.key === "coding.person.terminal")).toEqual([]);
  });

  test("a child with the Coding grant sees the same read-only row", async () => {
    const view = openChatCoding(makePerson("child"), { value: false, locked: true });
    const toggle = await view.findByRole("switch", { name: "Terminal" });
    expect(isDisabled(toggle)).toBe(true);
    expect(view.getByText("Set by a guardian")).toBeTruthy();
  });

  test("a switch left on by someone who is no longer a guardian reads off, with the reason", async () => {
    const view = openChatCoding(makePerson("teen"), { value: false, locked: true, reason: "Off until a guardian turns it on." });
    const toggle = await view.findByRole("switch", { name: "Terminal" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(view.getByText("Off until a guardian turns it on.")).toBeTruthy();
  });

  test("a guardian's yes shows as on and still read-only for the teen", async () => {
    const view = openChatCoding(makePerson("teen"), { value: true, locked: true });
    const toggle = await view.findByRole("switch", { name: "Terminal" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(isDisabled(toggle)).toBe(true);
  });
});

test("the visible-keys list shows a minor the row only; nothing else of the coding group is added", () => {
  for (const band of ["child", "teen"] as const) expect(minorVisibleSettingKeys(band)!.has("coding.person.terminal")).toBe(true);
  expect(minorVisibleSettingKeys("adult")).toBeUndefined();
});

describe("an owner or admin sets the terminal for a minor from that person's access page", () => {
  const base = { nickname: null, avatar_seed: "x", bio: null, accent: null, source: "hub", local_only: false, created_at: "2026-09-05T00:00:00.000Z", updated_at: "2026-09-05T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, controls: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, sessionLockRequired: false, sessionLockTimeoutMinutes: 0 };
  const sage = { ...base, id: "person-sage", display_name: "Sage", role: "owner", age_band: "adult" } as unknown as Roster;
  const marlow = { ...base, id: "person-marlow", display_name: "Marlow", role: "teen", age_band: "teen" } as unknown as PersonRosterEntry;
  const dana = { ...base, id: "person-dana", display_name: "Dana", role: "adult", age_band: "adult" } as unknown as PersonRosterEntry;

  function stub(onTerminal: { value: boolean }) {
    const original = globalThis.fetch;
    const puts: Array<{ scope: string; key: string; value: unknown }> = [];
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input); const method = init?.method ?? "GET";
      if (url.includes("/overrides")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/settings/registry")) return Promise.resolve(Response.json([terminalKey]));
      if (url.includes("/features")) return Promise.resolve(Response.json({ features: [] }));
      if (url.endsWith("/api/settings") && method === "PUT") { const body = JSON.parse(String(init!.body)); puts.push(body); onTerminal.value = body.value as boolean; return Promise.resolve(Response.json({ key: body.key, value: body.value, source: "user", label: "Terminal", level: "basic", secret: false })); }
      // The hub keeps a teen's whole scope closed to an owner; only the one switch can be read by key (lib/settings.ts listValues).
      if (url.includes("/api/settings?scope=person") && !url.includes("&key=coding.person.terminal")) return Promise.resolve(Response.json({ error: "cannot access another person's settings" }, { status: 403 }));
      if (url.includes("/api/settings?scope=person")) return Promise.resolve(Response.json([{ key: terminalKey.key, value: onTerminal.value, source: onTerminal.value ? "user" : "default", label: "Terminal", help: terminalKey.help, level: "basic", secret: false }]));
      if (url.includes("/api/people")) return Promise.resolve(Response.json([]));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    return { puts, restore: () => { globalThis.fetch = original; } };
  }

  test("the owner finds a Terminal switch for the teen and turning it on sends the write for the teen's scope; the next read shows it on", async () => {
    const state = { value: false };
    const s = stub(state);
    try {
      const view = renderWithQueryClient(<MemoryRouter><PersonAccessEditor viewer={sage} target={marlow} onBack={() => {}} /></MemoryRouter>);
      const toggle = await view.findByRole("switch", { name: /Terminal for Marlow/ });
      expect(isDisabled(toggle)).toBe(false);
      fireEvent.click(toggle);
      await waitFor(() => expect(s.puts).toContainEqual({ scope: "person:person-marlow", key: "coding.person.terminal", value: true }));
      await waitFor(() => expect(view.getByRole("switch", { name: /Terminal for Marlow/ }).getAttribute("aria-checked")).toBe("true"));
    } finally { s.restore(); }
  });

  test("an adult target has no such switch, because an adult's terminal is their own", async () => {
    const s = stub({ value: false });
    try {
      const view = renderWithQueryClient(<MemoryRouter><PersonAccessEditor viewer={sage} target={dana} onBack={() => {}} /></MemoryRouter>);
      await view.findByText("Role");
      expect(view.queryByRole("switch", { name: /Terminal/ })).toBeNull();
    } finally { s.restore(); }
  });
});
