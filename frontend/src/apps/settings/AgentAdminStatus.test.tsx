import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AgentAdminStatus } from "@/apps/settings/AgentAdminStatus";
import { adminConnectionsApi } from "@/apps/settings/agentAdminApi";
import { ApiError, type Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const roster = [
  { id: "p-sage", display_name: "Sage", role: "owner" },
  { id: "p-nova", display_name: "Nova", role: "adult" },
  { id: "p-willow", display_name: "Willow", role: "adult" },
  { id: "p-pippa", display_name: "Pippa", role: "child" },
] as Roster[];
const boss = roster[0]!;

const connected = [{ person_id: "p-sage", claude_code: true, codex: true }, { person_id: "p-nova", claude_code: false, codex: true }, { person_id: "p-willow", claude_code: true, codex: false }];
function hub(rows: unknown = connected) {
  globalThis.fetch = mock((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).includes("/api/code/accounts/people") ? { people: rows } : roster))) as unknown as typeof fetch;
}
const draw = (person: Roster) => renderWithQueryClient(<MemoryRouter><AgentAdminStatus person={person} /></MemoryRouter>);

describe("Settings, Who is connected", () => {
  test("shows Claude Code and Codex as connected or not connected for each adult, and no child", async () => {
    hub();
    const view = draw(boss);
    const sage = within(await view.findByTestId("agent-status-sage"));
    expect(sage.getByText("Claude Code: Connected")).toBeTruthy();
    expect(sage.getByText("Codex: Connected")).toBeTruthy();
    expect(within(view.getByTestId("agent-status-nova")).getByText("Claude Code: Not connected")).toBeTruthy();
    expect(within(view.getByTestId("agent-status-willow")).getByText("Codex: Not connected")).toBeTruthy();
    expect(view.queryByText("Pippa")).toBeNull();
    expect(view.container.textContent).not.toMatch(/Claude API|Local coder|Needs attention/);
  });

  test("links to the existing admin visibility notice and does not repeat it", async () => {
    hub();
    const view = draw(boss);
    expect((await view.findByRole("link", { name: "See what was asked and run" })).getAttribute("href")).toBe("/settings/devices/computers");
    expect(view.container.textContent).not.toContain("admins can see");
  });

  test("no usage, last-used or secret text anywhere", async () => {
    hub();
    const view = draw(boss);
    await view.findByTestId("agent-status-sage");
    expect(view.container.textContent ?? "").not.toMatch(/usage|last used|tokens?|window|resets|%|secret|password|bearer|api[_ ]?key|sk-/i);
    expect(view.queryByRole("progressbar")).toBeNull();
  });

  test("an adult, a teen and a child see nothing and fetch nothing", () => {
    hub();
    for (const role of ["adult", "teen", "child", "guest"]) {
      expect(draw({ ...boss, role } as Roster).container.textContent).toBe("");
      cleanup();
    }
    expect((globalThis.fetch as unknown as ReturnType<typeof mock>).mock.calls).toHaveLength(0);
  });

  test("an admin sees it", async () => {
    hub();
    expect(await draw({ ...boss, role: "admin" } as Roster).findByRole("region", { name: "Who is connected" })).toBeTruthy();
  });

  test("a 403 from the hub shows a plain message with the next step", async () => {
    hub();
    const list = adminConnectionsApi.list;
    adminConnectionsApi.list = () => Promise.reject(new ApiError("forbidden", 403));
    try {
      const view = draw(boss);
      expect(await view.findByText(/Only owners and admins can see this\. Ask an owner/)).toBeTruthy();
    } finally { adminConnectionsApi.list = list; }
  });

  test("a sign-in the hub could not check reads as not checked, never as not connected", async () => {
    hub([{ person_id: "p-sage", claude_code: null, codex: false }]);
    const sage = within(await draw(boss).findByTestId("agent-status-sage"));
    expect(sage.getByText("Claude Code: Not checked")).toBeTruthy();
    expect(sage.getByText("Codex: Not connected")).toBeTruthy();
  });
});
