import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { IntegrationsAdd } from "@/apps/settings/IntegrationsAdd";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const listing = {
  instances: [],
  discovered: [{ id: "home_assistant:uuid-1", type: "home_assistant", unique_id: "uuid-1", label: "Main house", address: "http://ha.test:8123", version: "2026.12.1" }],
  types: [{ type: "home_assistant", name: "Home Assistant" }, { type: "plex", name: "Plex" }],
};

function mockApi(sent: Array<{ url: string; body: unknown }>) {
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
      return Promise.resolve(Response.json(url.endsWith("/ignore") ? { ok: true } : { id: "x", type: "home_assistant", instance: "main-house", label: "Main house", address: "http://ha.test:8123", unique_id: "uuid-1", virtual: false, test: { ok: true, role: "user", features: [], message: "Connected as viewer. Home Assistant 2026.12.1." } }));
    }
    return Promise.resolve(Response.json(listing));
  }) as unknown as typeof fetch;
}

test("discovered cards render with Set up and Ignore, and the types list ends with Other (MCP server)", async () => {
  mockApi([]);
  const view = renderWithQueryClient(<IntegrationsAdd />);
  await waitFor(() => expect(view.getByText("Main house")).toBeTruthy());
  expect(view.getByText("Found on your network")).toBeTruthy();
  expect(view.getByRole("button", { name: "Set up" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Ignore" })).toBeTruthy();
  expect(view.getByText("Home Assistant")).toBeTruthy();
  expect(view.getByRole("button", { name: "Other (MCP server)" })).toBeTruthy();
});

test("Set up with a token posts to confirm and shows the Test line; Ignore posts to ignore", async () => {
  const sent: Array<{ url: string; body: unknown }> = [];
  mockApi(sent);
  const view = renderWithQueryClient(<IntegrationsAdd />);
  await waitFor(() => expect(view.getByText("Main house")).toBeTruthy());
  fireEvent.click(view.getByRole("button", { name: "Set up" }));
  fireEvent.change(view.getByLabelText("Access token"), { target: { value: "tok-test-value" } });
  fireEvent.click(view.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(view.getByText("Connected as viewer. Home Assistant 2026.12.1.")).toBeTruthy());
  const confirm = sent.find((call) => call.url.includes("/confirm"));
  expect(confirm?.url).toContain(encodeURIComponent("home_assistant:uuid-1"));
  expect(confirm?.body).toMatchObject({ token: "tok-test-value" });
  fireEvent.click(view.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(view.getByRole("button", { name: "Ignore" })).toBeTruthy());
  fireEvent.click(view.getByRole("button", { name: "Ignore" }));
  await waitFor(() => expect(sent.some((call) => call.url.endsWith("/ignore"))).toBe(true));
});

function mockSignIn(sent: Array<{ url: string; body: unknown }>) {
  let polls = 0;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      sent.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
      if (url.endsWith("/plex/pin")) return Promise.resolve(Response.json({ id: 7, code: "ABCD", authUrl: "https://app.plex.test/auth#?code=ABCD" }));
      if (url.includes("/plex/pin/7/poll")) { polls += 1; return Promise.resolve(Response.json({ status: polls < 2 ? "waiting" : "linked" })); }
      if (url.endsWith("/oauth/start")) return Promise.resolve(Response.json({ authorizeUrl: "http://ha.test:8123/auth/authorize?x=1" }));
    }
    return Promise.resolve(Response.json(listing));
  }) as unknown as typeof fetch;
}

test("Home Assistant offers Sign in first, with the token paste labelled as the second way, inside the kit card", async () => {
  const sent: Array<{ url: string; body: unknown }> = [];
  mockSignIn(sent);
  const opened: string[] = [];
  const realOpen = window.open; window.open = ((url: string) => { opened.push(url); return null; }) as typeof window.open;
  const view = renderWithQueryClient(<IntegrationsAdd />);
  await waitFor(() => expect(view.getByText("Main house")).toBeTruthy());
  fireEvent.click(view.getByRole("button", { name: "Set up" }));
  const signIn = view.getByRole("button", { name: "Sign in with Home Assistant" });
  const paste = view.getByText("Or paste an access token");
  expect(signIn.compareDocumentPosition(paste) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(view.getByRole("group", { name: "Setting up a service" })).toBeTruthy();
  fireEvent.click(signIn);
  await waitFor(() => expect(opened[0]).toContain("/auth/authorize"));
  expect(sent.find((call) => call.url.endsWith("/oauth/start"))?.body).toMatchObject({ address: "http://ha.test:8123" });
  window.open = realOpen;
});

test("Plex offers Sign in with Plex: opens the auth link and polls until linked", async () => {
  const sent: Array<{ url: string; body: unknown }> = [];
  mockSignIn(sent);
  const opened: string[] = [];
  const realOpen = window.open; window.open = ((url: string) => { opened.push(url); return null; }) as typeof window.open;
  const view = renderWithQueryClient(<IntegrationsAdd />);
  await waitFor(() => expect(view.getByRole("button", { name: "Plex" })).toBeTruthy());
  fireEvent.click(view.getByRole("button", { name: "Plex" }));
  fireEvent.click(view.getByRole("button", { name: "Sign in with Plex" }));
  await waitFor(() => expect(opened[0]).toContain("app.plex.test"));
  await waitFor(() => expect(view.getByText("Signed in to Plex.")).toBeTruthy(), { timeout: 8000 });
  expect(sent.filter((call) => call.url.includes("/plex/pin/7/poll")).length).toBeGreaterThanOrEqual(2);
  window.open = realOpen;
});
