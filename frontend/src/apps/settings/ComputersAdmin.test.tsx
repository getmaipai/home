import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { ComputersAdmin } from "@/apps/settings/ComputersAdmin";
import { settingsArea } from "@/shell/pages/settings/settingsAreas";
import type { Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const boss = { id: "p-owner", display_name: "Sage", role: "owner" } as Roster;
const computer = (over = {}) => ({ id: "pcabcdef1", name: "Studio", platform: "macos", online: true, folders: ["site", "docs"], ceiling: "folders", hub_host: false, ...over });
type Call = { url: string; method: string; body?: unknown };

function hub(computers: unknown[], grants: unknown[] = []) {
  const calls: Call[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.endsWith("/api/people")) return Promise.resolve(Response.json([boss, { id: "p-nova", display_name: "Nova", role: "adult" }, { id: "p-guest", display_name: "Riff", role: "guest" }]));
    if (url.endsWith("/api/code/computers/audit/all")) return Promise.resolve(Response.json({
      running: [{ person_id: "p-nova", person: "Nova", computer_id: "pcabcdef1", computer: "Studio", level: "folders" }],
      audit: [{ id: "a1", computer_id: "pcabcdef1", computer: "Studio", person_id: "p-nova", person: "Nova", kind: "asked", level: "folders", command: "git status", at: "2026-12-16T12:00:00.000Z", reported_by_computer: false }],
    }));
    if (url.endsWith("/api/code/computers")) return Promise.resolve(Response.json(computers));
    if (url.endsWith("/access") && method === "GET") return Promise.resolve(Response.json(grants));
    return Promise.resolve(Response.json({ ok: true, stopped: 1 }));
  }) as unknown as typeof fetch;
  return calls;
}
const grant = (over = {}) => ({ id: "cacc-abc123", person_id: "p-nova", computer_id: "pcabcdef1", level: "folders", folders: ["site"], approval: "ask_each", hub_data: false, ...over });

describe("Settings, Computers", () => {
  test("is an owner or admin page under Devices", () => {
    const area = settingsArea("settings")!;
    const devices = area.sections.find((s) => s.id === "devices")!;
    expect(devices.min_role).toBe("admin");
    expect(devices.pages?.find((page) => page.id === "computers")?.min_role).toBe("admin");
    expect(area.groups.find((g) => g.sections.includes("people-safety"))?.sections).toContain("devices");
  });

  test("shows people by computers, who is running, and the commands; a guest is not listed; nobody else sees any of it", async () => {
    hub([computer()], [grant()]);
    const view = renderWithQueryClient(<ComputersAdmin person={boss} />);
    expect(await view.findByText("site · Asks before each command")).toBeTruthy();
    expect(view.queryByText("Riff")).toBeNull();
    expect(await view.findByText(/1 session running/)).toBeTruthy();
    expect(await view.findByText("git status")).toBeTruthy();
    cleanup();
    const calls = hub([computer()]);
    expect(renderWithQueryClient(<ComputersAdmin person={{ ...boss, role: "adult" } as Roster} />).container.textContent).toBe("");
    expect(calls).toEqual([]);
  });

  test("whole machine is turned off: one plain line, never offered, and a stored grant says it gives no access", async () => {
    hub([computer({ ceiling: "machine" })], [grant({ level: "machine", folders: [] })]);
    const view = renderWithQueryClient(<ComputersAdmin person={boss} />);
    expect(await view.findByText("Whole machine access is turned off for now.")).toBeTruthy();
    expect(view.getByText("Turned off for now, so this gives no access")).toBeTruthy();
    expect(view.queryByText(/no sandbox/)).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Access for Nova on Studio" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    fireEvent.click(dialog.getByRole("combobox", { name: "Level" }));
    expect(await within(document.body).findByRole("option", { name: "Chosen folders" })).toBeTruthy();
    expect(within(document.body).queryByRole("option", { name: "Whole machine" })).toBeNull();
    expect(dialog.getByText(/The most this computer allows/).textContent).toContain("Chosen folders");
  });

  test("changes and removes a grant, and stops a computer after asking", async () => {
    const calls = hub([computer()], [grant()]);
    const view = renderWithQueryClient(<ComputersAdmin person={boss} />);
    fireEvent.click(await view.findByRole("button", { name: "Access for Nova on Studio" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/access"))?.body).toEqual({ person_id: "p-nova", level: "folders", folders: ["site"], approval: "ask_each", hub_data: false }));
    fireEvent.click(await view.findByRole("button", { name: "Access for Nova on Studio" }));
    fireEvent.click(within(await within(document.body).findByRole("dialog")).getByRole("button", { name: "Remove access" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/access/cacc-abc123"))).toBe(true));
    fireEvent.click(await view.findByRole("button", { name: "Stop all on Studio" }));
    expect(calls.some((c) => c.url.endsWith("/stop"))).toBe(false);
    fireEvent.click(within(await within(document.body).findByRole("alertdialog")).getByRole("button", { name: "Stop all" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/pcabcdef1/stop"))).toBe(true));
  });

  test("a new grant cannot be saved without a folder, and a level over the computer's limit is not offered", async () => {
    hub([computer({ ceiling: "look" })]);
    const view = renderWithQueryClient(<ComputersAdmin person={boss} />);
    fireEvent.click(await view.findByRole("button", { name: "Access for Nova on Studio" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    expect((dialog.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    expect(dialog.getByRole("combobox", { name: "Level" }).textContent).toContain("Look only");
    expect(dialog.queryByRole("button", { name: "Remove access" })).toBeNull();
  });
});
