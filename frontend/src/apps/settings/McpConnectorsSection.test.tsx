import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { McpConnectorsSection } from "./McpConnectorsSection";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

test("adds a connector, reviews its tools, then approves the pin", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/settings/connectors") && init?.method !== "POST") return Response.json({ connectors: [{ id: "c1", name: "Test connector", enabled: true, transport: { kind: "http", url: "https://example.test/mcp" }, pins: {}, tools: [] }] });
    if (url.endsWith("/api/settings/connectors") && init?.method === "POST") { calls.push("add"); return Response.json({ id: "c1", name: "Test connector", enabled: true, transport: { kind: "http", url: "https://example.test/mcp" }, pins: {}, tools: [] }, { status: 201 }); }
    if (url.endsWith("/review")) { calls.push("review"); return Response.json({ tools: [{ name: "c1__hello", description: "Returns a greeting", changed: false, approved: false }] }); }
    if (url.endsWith("/approve")) { calls.push("approve"); return Response.json({ tools: [{ name: "c1__hello", description: "Returns a greeting", changed: false, approved: true }] }); }
    throw new Error(`unstubbed fetch ${url}`);
  }) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<McpConnectorsSection />);
    fireEvent.change(await view.findByLabelText("Connector name"), { target: { value: "Test connector" } });
    fireEvent.change(view.getByLabelText("MCP server URL"), { target: { value: "https://example.test/mcp" } });
    fireEvent.click(view.getByRole("button", { name: "Add connector" }));
    await waitFor(() => expect(calls).toContain("add"));
    fireEvent.click(await view.findByRole("button", { name: "Review tools" }));
    await view.findByText(/Returns a greeting/);
    fireEvent.click(view.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(calls).toEqual(["add", "review", "approve"]));
  } finally { globalThis.fetch = original; }
});
