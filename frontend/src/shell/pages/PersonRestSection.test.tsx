// HOME-05: the guardian's Quiet time and study section: every control is the registry's, a save goes to the child's own scope, and an empty or odd reply draws nothing and does not crash.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PersonRestSection } from "@/shell/pages/PersonRestSection";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { ResolvedSetting } from "@/lib/api";
import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

afterEach(cleanup);

const base = { scope: "person", level: "basic", secret: false, lives_in: "person.rest", honoured_by: ["home"] };
const registry = [
  { ...base, key: "person.chat_quiet.enabled", selector: "boolean", default: false, label: "Quiet time", help: "Quiet time help.", copy: { does: "Quiet time does." } },
  { ...base, key: "person.chat_quiet.from", selector: "time", default: "21:00", label: "Quiet time starts", help: "Starts help.", copy: { does: "Starts does." } },
  { ...base, key: "person.chat_quiet.to", selector: "time", default: "07:00", label: "Quiet time ends", help: "Ends help.", copy: { does: "Ends does." } },
  { ...base, key: "person.chat_quiet.days", selector: "select", range: { options: ["mon", "tue"], multiple: true }, default: ["mon", "tue"], label: "Quiet time on", help: "Days help.", copy: { does: "Days does.", option_labels: { mon: "Monday", tue: "Tuesday" } } },
  { ...base, key: "person.study_mode.enabled", selector: "boolean", default: false, label: "Study mode", help: "Study help.", copy: { does: "Study does." } },
  { ...base, key: "person.study_mode.from", selector: "time", default: null, label: "Study mode starts", help: "Study starts help.", copy: { does: "Study starts does." } },
] as unknown as SettingsKey[];
const row = (key: string, v: unknown): ResolvedSetting => ({ key, value: v, source: "default", label: registry.find((k) => k.key === key)!.label, level: "basic", secret: false });

function stub(values: unknown) {
  const original = globalThis.fetch;
  const calls: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.includes("/api/settings/registry")) return Promise.resolve(Response.json(registry));
    if (method === "PUT" && url.endsWith("/api/settings")) { const body = JSON.parse(String(init!.body)) as { key: string; value: unknown }; return Promise.resolve(Response.json(row(body.key, body.value))); }
    if (url.includes("/api/settings?scope=")) return Promise.resolve(Response.json(values));
    throw new Error(`unstubbed fetch: ${method} ${url}`);
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

describe("PersonRestSection", () => {
  test("draws the registry's own words for quiet time and study mode, and a switch saves to the child's scope", async () => {
    const fetches = stub(registry.map((k) => row(k.key, k.default)));
    try {
      const view = renderWithQueryClient(<MemoryRouter><PersonRestSection personId="person-nova" /></MemoryRouter>);
      const quiet = await view.findByRole("switch", { name: "Quiet time" });
      expect(view.getByText("Quiet time starts")).toBeTruthy();
      expect(view.getByText("Study mode")).toBeTruthy();
      fireEvent.click(quiet);
      await waitFor(() => expect(fetches.calls.some((c) => c.method === "PUT" && JSON.stringify(c.body) === JSON.stringify({ scope: "person:person-nova", key: "person.chat_quiet.enabled", value: true }))).toBe(true));
    } finally { fetches.restore(); }
  });
  test("an empty {} reply draws nothing and does not crash", async () => {
    const fetches = stub({});
    try {
      const view = renderWithQueryClient(<MemoryRouter><PersonRestSection personId="person-nova" /></MemoryRouter>);
      await waitFor(() => expect(fetches.calls.some((c) => c.url.includes("/api/settings?scope="))).toBe(true));
      expect(view.getByTestId("person-rest-section")).toBeTruthy();
      expect(view.queryByRole("switch")).toBeNull();
    } finally { fetches.restore(); }
  });
  test("a list the hub left empty for this viewer (a person's own page) draws no control", async () => {
    const fetches = stub([]);
    try {
      const view = renderWithQueryClient(<MemoryRouter><PersonRestSection personId="person-nova" /></MemoryRouter>);
      await waitFor(() => expect(fetches.calls.some((c) => c.url.includes("/api/settings?scope="))).toBe(true));
      expect(view.queryByRole("switch")).toBeNull();
      expect(view.queryByText("Quiet time starts")).toBeNull();
    } finally { fetches.restore(); }
  });
});
