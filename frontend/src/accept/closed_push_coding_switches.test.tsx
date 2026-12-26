// CODE-NOTIFY-02: under the "Alert me when MaiPai is closed" switch, a person Code admits gets two more switches:
// "Coding sessions" (on by default) and "Show session names" (off by default). A person with coding off sees neither row.
// A browser that cannot take push is told to add MaiPai to the Home Screen first.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ClosedPushCodingSwitches } from "@/shell/pages/settings/ClosedPushSettings";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { api } from "@/lib/api";

const original = { access: api.codingAccess, values: api.settingsValues, set: api.setSetting };
const hadPushManager = "PushManager" in window;
let stored: Record<string, boolean>;
beforeEach(() => {
  stored = {};
  api.settingsValues = mock(async () => Object.entries(stored).map(([key, value]) => ({ key, value, isSet: true }))) as never;
  api.setSetting = mock(async (_scope: string, key: string, value: unknown) => { stored[key] = value as boolean; return { key, value } as never; }) as never;
  (window as unknown as { PushManager?: unknown }).PushManager = class {};
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {} });
});
afterEach(() => {
  cleanup();
  api.codingAccess = original.access; api.settingsValues = original.values; api.setSetting = original.set;
  if (!hadPushManager) delete (window as unknown as { PushManager?: unknown }).PushManager;
});

test("a person Code admits sees both switches, Coding sessions on and Show session names off", async () => {
  api.codingAccess = mock(async () => ({ allowed: true, can_create: true })) as never;
  const view = renderWithQueryClient(<ClosedPushCodingSwitches personId="person-1" />);
  const sessions = await view.findByRole("switch", { name: "Coding sessions" });
  const names = await view.findByRole("switch", { name: "Show session names" });
  await waitFor(() => expect(sessions.getAttribute("aria-checked")).toBe("true"));
  expect(names.getAttribute("aria-checked")).toBe("false");
});

test("turning a switch on saves its own key for the person", async () => {
  api.codingAccess = mock(async () => ({ allowed: true, can_create: true })) as never;
  const view = renderWithQueryClient(<ClosedPushCodingSwitches personId="person-1" />);
  fireEvent.click(await view.findByRole("switch", { name: "Show session names" }));
  await waitFor(() => expect(api.setSetting).toHaveBeenCalledWith("person:person-1", "coding.person.closed_push_names", true));
  fireEvent.click(await view.findByRole("switch", { name: "Coding sessions" }));
  await waitFor(() => expect(api.setSetting).toHaveBeenCalledWith("person:person-1", "coding.person.closed_push", false));
});

test("a person with coding off sees neither row", async () => {
  api.codingAccess = mock(async () => ({ allowed: false, can_create: false })) as never;
  const view = renderWithQueryClient(<ClosedPushCodingSwitches personId="person-1" />);
  await waitFor(() => expect(api.codingAccess).toHaveBeenCalled());
  expect(view.queryByRole("switch", { name: "Coding sessions" })).toBeNull();
  expect(view.queryByRole("switch", { name: "Show session names" })).toBeNull();
  expect(view.queryByText("Show session names")).toBeNull();
});

test("a browser that cannot take push is told to add MaiPai to the Home Screen first", async () => {
  api.codingAccess = mock(async () => ({ allowed: false, can_create: false })) as never;
  delete (window as unknown as { PushManager?: unknown }).PushManager;
  const view = renderWithQueryClient(<ClosedPushCodingSwitches personId="person-1" />);
  expect(await view.findByText("Add MaiPai to your Home Screen first, then turn this on.")).toBeTruthy();
});

test("a browser that can take push does not show the Home Screen line", async () => {
  api.codingAccess = mock(async () => ({ allowed: true, can_create: true })) as never;
  const view = renderWithQueryClient(<ClosedPushCodingSwitches personId="person-1" />);
  await view.findByRole("switch", { name: "Coding sessions" });
  expect(view.queryByText("Add MaiPai to your Home Screen first, then turn this on.")).toBeNull();
});
