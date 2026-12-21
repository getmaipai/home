import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { WithoutAsking } from "@/apps/settings/WithoutAsking";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

describe("Without asking written rules", () => {
  test("reads the complete scope, shows two plain rules, and reloads after removing one", async () => {
    const original = globalThis.fetch;
    let stored = JSON.stringify([
      { action: "purchase", decision: "ask", words: "Ask me before buying anything" },
      { action: "send_message", decision: "block", words: "Never email anyone" },
    ]);
    const calls: string[] = [];
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/settings?scope=")) {
        calls.push(url);
        if (url.includes("key=")) return Response.json({ error: "unsupported settings key filter" }, { status: 400 });
        return Response.json([{ key: "approvals.plain_rules", value: stored }]);
      }
      if (url === "/api/settings" && init?.method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { value: string };
        stored = body.value;
        return Response.json({ ok: true });
      }
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<MemoryRouter><WithoutAsking person={{ id: "person-1" }} /></MemoryRouter>);
      await view.findByText("Ask me before buying anything");
      expect(view.getByText("Asks first: buying")).toBeTruthy();
      expect(view.getByText("Never: sending messages")).toBeTruthy();
      fireEvent.click(view.getAllByRole("button", { name: "Remove" })[0]!);
      await waitFor(() => expect(stored).toContain('"send_message"'));
      await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
      expect(view.queryByText("Ask me before buying anything")).toBeNull();
      expect(view.getByText("Never: sending messages")).toBeTruthy();
      expect(calls.every((url) => !url.includes("key="))).toBe(true);
    } finally { globalThis.fetch = original; }
  });

  test("an adult sees and can remove their own rules without household controls", async () => {
    const original = globalThis.fetch;
    let stored = JSON.stringify([{ action: "purchase", decision: "ask", words: "Ask me first" }]);
    globalThis.fetch = mock(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") { stored = JSON.parse(String(init.body)).value; return Response.json({ ok: true }); }
      return Response.json([{ key: "approvals.plain_rules", value: stored }]);
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<MemoryRouter><WithoutAsking person={{ id: "person-1", role: "adult" }} /></MemoryRouter>);
      expect(await view.findByText("Ask me first")).toBeTruthy();
      expect(view.queryByText("Do it at once, ask first, or never.")).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Remove" }));
      await waitFor(() => expect(stored).toBe("[]"));
    } finally { globalThis.fetch = original; }
  });
});
