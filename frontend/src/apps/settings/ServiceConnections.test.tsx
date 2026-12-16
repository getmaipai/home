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
  await waitFor(() => expect(view.getByText("Nothing added yet.")).toBeTruthy());
  fireEvent.change(view.getByLabelText("Name"), { target: { value: "Main server" } });
  fireEvent.change(view.getByLabelText("Address"), { target: { value: "http://192.168.1.20:3001" } });
  fireEvent.change(view.getByLabelText("Status page name"), { target: { value: "home" } });
  fireEvent.click(view.getByRole("button", { name: "Add service" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({ label: "Main server", address: "http://192.168.1.20:3001", status_page: "home" });
});
