// Rule 12 step 11: the Code entry is hidden from every nav surface (rail, phone bar, All apps) when coding.legacy_redirect is on, and present when off.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { useAppCatalog, useAppRows } from "@/shell/useAppCatalog";
import { codeRowHidden } from "@/shell/codeRedirect";
import type { AppRow } from "@/lib/api";

const row = (pkg: string): AppRow => ({ package: pkg, page: "index", label: pkg === "code" ? "Code" : "Weather", icon: "terminal", description: "x", category: "Utilities", keywords: [], sections: [], to: `/apps/${pkg}`, incognito: "unaffected" } as AppRow);
let setting: unknown; let apps: unknown; let baseFetch: typeof fetch; let settingReads = 0;

function List() { const cat = useAppCatalog(); const rows = useAppRows(); return <p data-testid="out">{cat.map((a) => a.to).join(",")}|{(rows ?? []).map((r) => r.package).join(",")}</p>; }
const open = () => render(<QueryClientProvider client={createQueryClient()}><List /></QueryClientProvider>);

beforeEach(() => {
  settingReads = 0; setting = true; apps = [row("code"), row("weather")];
  baseFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/apps")) return Promise.resolve(Response.json(apps));
    if (url.includes("/api/settings?scope=household")) { settingReads++; return Promise.resolve(Response.json(setting === undefined ? {} : [{ key: "coding.legacy_redirect", value: setting, source: "default" }])); }
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = baseFetch; });

describe("the Code entry", () => {
  test("is hidden from the catalog and the app rows while the redirect is on", async () => {
    const view = open();
    await waitFor(() => expect(view.getByTestId("out").textContent).toContain("weather"));
    await waitFor(() => expect(view.getByTestId("out").textContent).not.toContain("code"));
  });
  test("is present when the setting is off", async () => {
    setting = false;
    const view = open();
    await waitFor(() => expect(settingReads).toBeGreaterThan(0));
    await waitFor(() => expect(view.getByTestId("out").textContent).toContain("/apps/code"));
  });
  test("an empty {} reply keeps the default: hidden, no throw", async () => {
    setting = undefined;
    const view = open();
    await waitFor(() => expect(view.getByTestId("out").textContent).not.toContain("/apps/code"));
  });
  test("a person whose list has no Code row (child, teen) never reads the household setting", async () => {
    apps = [row("weather")];
    const view = open();
    await waitFor(() => expect(view.getByTestId("out").textContent).toContain("weather"));
    expect(settingReads).toBe(0);
  });
  test("filtered_view shows the Code entry (rail and All apps) like off; redirect and moved_page hide it", async () => {
    for (const [value, shown] of [["filtered_view", true], ["off", true], ["redirect", false], ["moved_page", false]] as const) {
      setting = value; cleanup();
      const view = open();
      await waitFor(() => expect(settingReads).toBeGreaterThan(0));
      await waitFor(() => expect(view.getByTestId("out").textContent).toContain("weather"));
      if (shown) await waitFor(() => expect(view.getByTestId("out").textContent).toContain("/apps/code"));
      else await waitFor(() => expect(view.getByTestId("out").textContent).not.toContain("/apps/code"));
    }
  });
  test("flipping the household value mid-session moves the entry at once (no stale rail), filtered_view to redirect and back", async () => {
    setting = "filtered_view";
    const client = createQueryClient();
    const view = render(<QueryClientProvider client={client}><List /></QueryClientProvider>);
    await waitFor(() => expect(view.getByTestId("out").textContent).toContain("/apps/code"));
    for (const [next, shown] of [["redirect", false], ["off", true], ["moved_page", false], ["filtered_view", true]] as const) {
      setting = next;
      await client.invalidateQueries({ queryKey: ["settings-values", "household"] });
      if (shown) await waitFor(() => expect(view.getByTestId("out").textContent).toContain("/apps/code"));
      else await waitFor(() => expect(view.getByTestId("out").textContent).not.toContain("/apps/code"));
    }
  });
  test("codeRowHidden is the one rule", () => {
    expect(codeRowHidden(true, "code")).toBe(true);
    expect(codeRowHidden(false, "code")).toBe(false);
    expect(codeRowHidden(true, "weather")).toBe(false);
  });
});
