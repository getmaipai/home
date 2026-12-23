import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { McpConnectorsSection } from "./McpConnectorsSection";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

const PROXMOX = { key: "proxmox", name: "Proxmox", launch: "supervised_stdio", read_only: true, advanced: false, admin_only: false, installed: true, tool_allowlist: ["pve_list", "pve_start"] };
const HOME_ASSISTANT = { key: "homeassistant", name: "Home Assistant", launch: "http", read_only: false, advanced: false, admin_only: false, installed: true, tool_allowlist: [] };
const OTHER = { key: "other", name: "Other", launch: "http", read_only: false, advanced: true, admin_only: true, installed: true, tool_allowlist: [] };
const PRESETS = [PROXMOX, HOME_ASSISTANT, OTHER];

function connector(overrides: Record<string, unknown> = {}) {
  return { id: "c1", name: "Test connector", enabled: true, transport: { kind: "http", url: "https://example.test/mcp" }, pins: {}, tools: [], has_token: false, preset: null, installed: null, ...overrides };
}

/** Stubs fetch for this section: the connector list, the preset catalog, and whatever a test adds. */
function stubFetch(presets = PRESETS) {
  const calls: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/settings/connectors/presets")) return Response.json({ presets });
    if (url.endsWith("/api/settings/connectors") && init?.method !== "POST") return Response.json({ connectors: [connector()] });
    if (url.endsWith("/api/settings/connectors") && init?.method === "POST") {
      calls.push("add");
      bodies.push(JSON.parse(String(init.body)));
      return Response.json(connector(), { status: 201 });
    }
    if (url.endsWith("/review")) { calls.push("review"); return Response.json({ tools: [{ name: "c1__hello", description: "Returns a greeting", changed: false, approved: false }] }); }
    if (url.endsWith("/approve")) { calls.push("approve"); return Response.json({ tools: [{ name: "c1__hello", description: "Returns a greeting", changed: true, approved: true }] }); }
    throw new Error(`unstubbed fetch ${url}`);
  }) as unknown as typeof fetch;
  return { calls, bodies, restore: () => { globalThis.fetch = original; } };
}

async function pick(view: Awaited<ReturnType<typeof renderWithQueryClient>>, optionName: string) {
  fireEvent.click(await view.findByRole("combobox", { name: "Connector preset" }));
  fireEvent.click(await view.findByRole("option", { name: optionName }));
}

test("adds a connector, reviews its tools, then approves the pin", async () => {
  const stub = stubFetch();
  try {
    const view = renderWithQueryClient(<McpConnectorsSection />);
    await pick(view, "Other (advanced)");
    fireEvent.change(await view.findByLabelText("Connector name"), { target: { value: "Test connector" } });
    fireEvent.change(view.getByLabelText("Server address"), { target: { value: "https://example.test/mcp" } });
    fireEvent.click(view.getByRole("button", { name: "Add connector" }));
    await waitFor(() => expect(stub.calls).toContain("add"));
    const otherBody = stub.bodies[0]!;
    expect(otherBody).toMatchObject({ name: "Test connector", transport: { kind: "http", url: "https://example.test/mcp" }, toolAllowlist: [] });
    expect(otherBody.preset).toBeUndefined();
    fireEvent.click(await view.findByRole("button", { name: "Review tools" }));
    await view.findByText(/Returns a greeting/);
    fireEvent.click(view.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(stub.calls).toEqual(["add", "review", "approve"]));
  } finally { stub.restore(); }
});

test("picking Proxmox posts the preset with its address and key, then clears the key field", async () => {
  const stub = stubFetch();
  try {
    const view = renderWithQueryClient(<McpConnectorsSection />);
    await pick(view, "Proxmox");
    expect((await view.findByLabelText("Connector name") as HTMLInputElement).value).toBe("Proxmox");
    expect(await view.findByText("Read-only: write tools are off")).toBeTruthy();
    expect(await view.findByText("2 tools allowed")).toBeTruthy();
    fireEvent.change(view.getByLabelText("Proxmox address"), { target: { value: "https://pve.example.test:8006" } });
    fireEvent.change(view.getByLabelText("Read-only key"), { target: { value: "tok_example_1" } });
    fireEvent.click(view.getByRole("button", { name: "Add connector" }));
    await waitFor(() => expect(stub.calls).toContain("add"));
    const proxmoxBody = stub.bodies[0]!;
    expect(proxmoxBody).toMatchObject({ name: "Proxmox", preset: "proxmox", address: "https://pve.example.test:8006", token: "tok_example_1", toolAllowlist: [] });
    expect(proxmoxBody.transport).toBeUndefined();
    await waitFor(() => expect((view.getByLabelText("Read-only key") as HTMLInputElement).value).toBe(""));
  } finally { stub.restore(); }
});

test("a preset the hub has not installed disables Add and says so", async () => {
  const stub = stubFetch([{ ...PROXMOX, installed: false }, HOME_ASSISTANT, OTHER]);
  try {
    const view = renderWithQueryClient(<McpConnectorsSection />);
    await pick(view, "Proxmox");
    expect(await view.findByText("Not installed on this hub yet")).toBeTruthy();
    expect((view.getByRole("button", { name: "Add connector" }) as HTMLButtonElement).disabled).toBe(true);
  } finally { stub.restore(); }
});
