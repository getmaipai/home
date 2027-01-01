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

test("shows the step and the percent, and says the page reloads only once", async () => {
  const original = globalThis.fetch;
  let message = "Building the AI engine. This is the longest step.";
  globalThis.fetch = mock(async () => new Response(JSON.stringify({ installProgress: true, state: "running", percent: 55, message }))) as unknown as typeof fetch;
  try {
    const view = render(<UpdateOverlay />);
    await waitFor(() => expect(document.body.textContent).toContain("55%"));
    expect(document.body.textContent).toContain("This window reloads by itself");
    view.unmount();
    message = "Starting Home. This page reloads by itself when it is ready.";
    render(<UpdateOverlay />);
    await waitFor(() => expect(document.body.textContent).toContain("Starting Home."));
    expect(document.body.textContent).not.toContain("This window reloads by itself");
  } finally { globalThis.fetch = original; }
});

test("shows the installer's checklist with the current step marked", async () => {
  const original = globalThis.fetch;
  const steps = [{ id: "fetch", label: "Fetching the new version" }, { id: "build", label: "Building the app" }];
  globalThis.fetch = mock(async () => new Response(JSON.stringify({ installProgress: true, state: "running", percent: 30, step: "build", steps }))) as unknown as typeof fetch;
  try {
    render(<UpdateOverlay />);
    await waitFor(() => expect(document.querySelector('[aria-current="step"]')?.textContent).toContain("Building the app"));
    expect(document.querySelector('[data-state="done"]')?.textContent).toContain("Fetching the new version");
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
