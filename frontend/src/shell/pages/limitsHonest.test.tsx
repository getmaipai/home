// A limit control that does nothing misleads a parent. Only Media minutes are measured, so the other
// daily-minutes limits are not drawn until their time is measured (their keys and values stay).
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { SettingsRenderer } from "@/shell/pages/settings/SettingsRenderer";
import { PERSON_LIMIT_GROUP_IDS } from "@/shell/pages/settings/personLimits";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

const UNMETERED = ["family", "fun", "health", "home", "info", "learning", "robot_body", "utilities"];

test("none of the eight unmeasured daily-minutes limits is drawn; Media minutes still is", async () => {
  const registry = [...UNMETERED, "media"].map((name) => ({
    key: `allowance.${name}.daily_minutes`, scope: "person", selector: "number", default: 0, label: `Daily ${name} minutes`,
    level: "basic", secret: false, lives_in: "person.allowance", honoured_by: ["home"], range: { min: 0, max: 1440 },
  } as SettingsKey));
  const values = registry.map((key) => ({ key: key.key, value: 30, source: "user", label: key.label, level: "basic", secret: false }));
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/settings/registry")) return Promise.resolve(Response.json(registry));
    if (url.includes("/api/settings?scope=")) return Promise.resolve(Response.json(values));
    throw new Error(`unstubbed fetch: ${url}`);
  }) as unknown as typeof fetch;

  const view = renderWithQueryClient(<MemoryRouter><SettingsRenderer scope="person" scopeValue="person:person-bramble" only={PERSON_LIMIT_GROUP_IDS} /></MemoryRouter>);
  await waitFor(() => expect(view.getByText("Daily media minutes")).toBeTruthy());
  for (const name of UNMETERED) expect(view.queryByText(`Daily ${name} minutes`)).toBeNull();
});
