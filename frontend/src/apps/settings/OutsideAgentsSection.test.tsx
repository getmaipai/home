import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { OutsideAgentsSection } from "@/apps/settings/OutsideAgentsSection";
import type { Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

const roster = [
  { id: "p-sage", display_name: "Sage", role: "owner", age_band: "adult" },
  { id: "p-marlow", display_name: "Marlow", role: "adult", age_band: "adult" },
  { id: "p-teen", display_name: "Teen", role: "teen", age_band: "teen" },
] as unknown as Roster[];
const rows = [
  { person_id: "p-sage", claude_code: false, codex: false, claude_api: false, max_mode: "normal", max_external_sessions: null },
  { person_id: "p-marlow", claude_code: true, codex: false, claude_api: false, max_mode: "normal", max_external_sessions: null },
];

function stub() {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === "/api/code/admin/outside") return Promise.resolve(Response.json({ people: rows }));
    if (url === "/api/code/admin/outside/p-sage" && method === "PUT") return Promise.resolve(Response.json({ ...rows[0], ...(calls.at(-1)?.body as object) }));
    throw new Error(`unstubbed fetch: ${method} ${url}`);
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("admin sees adult outside agents and enabling Codex sends the full workers list; non-admin sees nothing", async () => {
  const server = stub();
  try {
    const admin = renderWithQueryClient(<OutsideAgentsSection viewer={{ id: "p-sage", role: "owner" }} people={roster} />);
    expect(await admin.findByRole("region", { name: "Outside agents" })).toBeTruthy();
    expect(await admin.findByRole("switch", { name: "Codex for Sage" })).toBeTruthy();
    expect(admin.getByRole("switch", { name: "Claude Code for Marlow" })).toBeTruthy();
    expect(admin.queryByText("Teen")).toBeNull();
    fireEvent.click(admin.getByRole("switch", { name: "Codex for Sage" }));
    await waitFor(() => expect(server.calls.some((call) => call.method === "PUT" && call.url.endsWith("/p-sage") && (call.body as { workers?: string[] }).workers?.includes("codex"))).toBe(true));
    const put = server.calls.find((call) => call.method === "PUT")!;
    expect((put.body as { workers: string[] }).workers).toEqual(["codex"]);

    cleanup();
    const adult = renderWithQueryClient(<OutsideAgentsSection viewer={{ id: "p-marlow", role: "adult" }} people={roster} />);
    expect(adult.queryByRole("region", { name: "Outside agents" })).toBeNull();
  } finally { server.restore(); }
});
