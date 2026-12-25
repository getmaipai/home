import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RobotDevTools } from "@/apps/settings/RobotDevTools";

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });
const show = (enabled: boolean | undefined) => render(<QueryClientProvider client={new QueryClient()}><RobotDevTools deviceId="robot-1" name="Rivet" enabled={enabled} /></QueryClientProvider>);

describe("per-robot developer tools switch", () => {
  test("it is off as reported, and turning it on sends the choice and says the program restarts", async () => {
    const sent: Array<{ url: string; method?: string; body: unknown }> = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => { sent.push({ url: String(url), method: init?.method, body: JSON.parse(String(init?.body)) }); return Response.json({ enabled: true, restarted: true }); }) as typeof fetch;
    const view = show(false);
    const toggle = view.getByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await view.findByText(/Developer tools are on for Rivet/);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toContain("/api/robots/hosts/robot-1/dev-tools");
    expect(sent[0]!.method).toBe("PUT");
    expect(sent[0]!.body).toEqual({ enabled: true });
  });

  test("nothing is shown before Home reports the value, and a failure says what to do", async () => {
    expect(show(undefined).queryByRole("switch")).toBeNull();
    cleanup();
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "Admin access is required." }), { status: 403 })) as unknown as typeof fetch;
    const view = show(true);
    fireEvent.click(view.getByRole("switch"));
    expect((await view.findByRole("alert")).textContent).toContain("Admin access");
  });

  test("a robot the shared gateway runs gets no switch, and the page says why", () => {
    const view = render(<QueryClientProvider client={new QueryClient()}><RobotDevTools deviceId="robot-2" name="Rover" enabled={false} supported={false} /></QueryClientProvider>);
    expect(view.queryByRole("switch")).toBeNull();
    expect(view.getByTestId("robot-dev-tools").textContent).toContain("Not available for Rover");
  });

  test("the help text is shown in full, never cut to two lines (a phone would hide the risk)", () => {
    expect(show(false).getByText(/For testing and repair/).className).not.toContain("line-clamp");
    cleanup();
    const view = render(<QueryClientProvider client={new QueryClient()}><RobotDevTools deviceId="robot-2" name="Rover" enabled={false} supported={false} /></QueryClientProvider>);
    expect(view.getByText(/The shared robot gateway runs/).className).not.toContain("line-clamp");
  });
});
