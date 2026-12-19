import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ServiceConnections } from "@/apps/settings/ServiceConnections";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

test("adding a service posts the name, address and status page", async () => {
  const sent: unknown[] = [];
  globalThis.fetch = mock((_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") sent.push(JSON.parse(String(init.body)));
    return Promise.resolve(Response.json({ connectors: [] }));
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<ServiceConnections />);
  await waitFor(() => expect(view.getAllByText("Nothing added yet.").length).toBeGreaterThan(0));
  fireEvent.change(view.getAllByLabelText("Name")[0]!, { target: { value: "Main server" } });
  fireEvent.change(view.getAllByLabelText("Address")[0]!, { target: { value: "http://192.168.1.20:3001" } });
  fireEvent.change(view.getByLabelText("Status page name"), { target: { value: "home" } });
  fireEvent.click(view.getAllByRole("button", { name: "Add service" })[0]!);
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({ label: "Main server", address: "http://192.168.1.20:3001", status_page: "home" });
});

test("Paperless and Mealie sections ask for passwords and Paperless add clears its token", async () => {
  const sent: unknown[] = [];
  globalThis.fetch = mock((_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") sent.push(JSON.parse(String(init.body)));
    return Promise.resolve(Response.json({ connectors: [] }));
  }) as unknown as typeof fetch;
  const view = renderWithQueryClient(<ServiceConnections />);
  await waitFor(() => expect(view.getByText("Paperless-ngx")).toBeTruthy());
  const tokens = view.getAllByLabelText("API token");
  expect(tokens).toHaveLength(2);
  expect(tokens[0]?.getAttribute("type")).toBe("password");
  fireEvent.change(view.getAllByLabelText("Name")[1]!, { target: { value: "Paperless" } });
  fireEvent.change(view.getAllByLabelText("Address")[1]!, { target: { value: "http://192.168.1.20:8000" } });
  fireEvent.change(tokens[0]!, { target: { value: "test-token-value" } });
  fireEvent.click(view.getAllByRole("button", { name: "Add service" })[1]!);
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({ type: "paperless", label: "Paperless", address: "http://192.168.1.20:8000", token: "test-token-value" });
  await waitFor(() => expect((view.getAllByLabelText("API token")[0] as HTMLInputElement).value).toBe(""));
  expect(view.getByText("Mealie")).toBeTruthy();
});

test("each service says what Home reads from it, and no placeholder looks like a real home address", async () => {
  globalThis.fetch = mock(() => Promise.resolve(Response.json({ connectors: [] }))) as unknown as typeof fetch;
  const view = renderWithQueryClient(<ServiceConnections />);
  await waitFor(() => expect(view.getAllByText("Nothing added yet.").length).toBeGreaterThan(0));
  expect(view.getByText(/scanned documents from your own Paperless server/)).toBeTruthy();
  expect(view.getByText(/recipes and meal plan from your own Mealie server/)).toBeTruthy();
  for (const input of Array.from(view.container.querySelectorAll("input"))) expect(input.getAttribute("placeholder") ?? "").not.toMatch(/192\.168\./);
});
