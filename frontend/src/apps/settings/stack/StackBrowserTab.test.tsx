// HOME-BROWSER-01: the Hosted browser screen is the shared page over Home's forwarder. The forwarder is a scripted fetch; the page itself is tested in the kit.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { MemoryRouter } from "react-router-dom";
import { StackBrowserTab } from "@/apps/settings/stack/StackBrowserTab";
import { BrowserPage } from "@/shell/pages/BrowserPage";
import { streamAddress } from "@/lib/stackBrowserClient";

afterEach(cleanup);
const realFetch = globalThis.fetch;
let wire: Array<{ method: string; path: string; body: unknown }> = [];

beforeEach(() => {
  wire = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    const method = init?.method ?? "GET"; const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    wire.push({ method, path: url.pathname, body });
    if (method === "GET" && url.pathname === "/api/browser/stack/sessions/suggest") return Response.json({ suggestions: [{ address: "https://www.youtube.com/", title: "YouTube", kind: "site" }] });
    if (method === "GET" && url.pathname === "/api/browser/stack/sessions") return Response.json({ sessions: [] });
    if (method === "GET" && url.pathname === "/api/browser/stack/connections") return Response.json({ default: { route: "direct" }, routes: [] });
    if (method === "POST" && url.pathname === "/api/browser/stack/sessions") return Response.json({ error: "The hosted browser is switched off. Turn it on in Settings, Browser.", code: "bad_request" }, { status: 503 });
    return Response.json({});
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

describe("Hosted browser screen and Browser app", () => {
  test("Settings shows the screen's title from the shared menu and a link to the Browser app", async () => {
    const view = renderWithQueryClient(<MemoryRouter><StackBrowserTab /></MemoryRouter>);
    const screen = within(view.container);
    expect(await screen.findByText("Hosted browser")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the Browser app" }).getAttribute("href")).toBe("/browser");
  });

  test("the Browser app shows the shared page; a refusal shows the Stack's own sentence", async () => {
    const view = renderWithQueryClient(<MemoryRouter><BrowserPage /></MemoryRouter>);
    const screen = within(view.container);
    const start = (await screen.findAllByRole("button", { name: "New tab" }))[0]!;
    fireEvent.click(start);
    expect(await screen.findByText(/switched off/)).toBeTruthy();
    await waitFor(() => expect(wire.some((call) => call.method === "POST" && call.path === "/api/browser/stack/sessions")).toBe(true));
    const sent = wire.find((call) => call.method === "POST")!.body as { id: string };
    expect(sent.id).toMatch(/^person-[a-z0-9]{8}$/);
  });

  test("typing in the address bar on a blank new tab asks Home's session-less suggest route and lists the answer", async () => {
    const view = renderWithQueryClient(<MemoryRouter><BrowserPage /></MemoryRouter>);
    const screen = within(view.container);
    const input = await screen.findByLabelText("Address");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "you" } });
    expect(await screen.findByRole("option", { name: /youtube\.com/ })).toBeTruthy();
    expect(wire.some((call) => call.method === "GET" && call.path === "/api/browser/stack/sessions/suggest")).toBe(true);
  });

  test("the picture socket goes to Home's own relay on the page's own host", () => {
    expect(streamAddress("person-abcd1234", { protocol: "http:", host: "home.example:8787" })).toBe("ws://home.example:8787/api/browser/stack/sessions/person-abcd1234/stream");
    expect(streamAddress("person-abcd1234", { protocol: "https:", host: "home.example" })).toBe("wss://home.example/api/browser/stack/sessions/person-abcd1234/stream");
  });
});
