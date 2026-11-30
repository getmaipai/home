import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { UpdateOverlay, parseUpdateStatus } from "@/shell/UpdateOverlay";

afterEach(() => { cleanup(); document.body.innerHTML = ""; });

test("only the placeholder's JSON counts as an update", () => {
  expect(parseUpdateStatus(JSON.stringify({ installProgress: true, state: "running", percent: 40 }))?.percent).toBe(40);
  expect(parseUpdateStatus("<!doctype html><html></html>")).toBeNull();
  expect(parseUpdateStatus(JSON.stringify({ ok: true }))).toBeNull();
});

test("blurs the window, blocks the app and shows progress while the placeholder answers", async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const original = globalThis.fetch;
  globalThis.fetch = mock(async () => new Response(JSON.stringify({ installProgress: true, state: "running", percent: 40, message: "Installing." }))) as unknown as typeof fetch;
  try {
    const view = render(<UpdateOverlay />, { container: document.getElementById("root")! });
    await waitFor(() => expect(document.body.textContent).toContain("Updating MaiPai Home"));
    expect(document.body.textContent).toContain("Installing.");
    expect(document.getElementById("root")!.hasAttribute("inert")).toBe(true);
    view.unmount();
  } finally { globalThis.fetch = original; }
});

test("draws nothing when the real hub answers", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = mock(async () => new Response("<html></html>")) as unknown as typeof fetch;
  try {
    render(<UpdateOverlay />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.body.textContent ?? "").not.toContain("Updating");
  } finally { globalThis.fetch = original; }
});
