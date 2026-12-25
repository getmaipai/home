// One bun process runs every test file of a shard. These pairs prove the preload (tests/preload.ts) clears what a test
// leaves behind: the second test of each pair fails when the first one's toast or page address is still there.
import { expect, test } from "bun:test";
import { act, render } from "@testing-library/react";
import { toast } from "sonner";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

test("a test raises a toast with a button and ends without dismissing it", async () => {
  const view = render(<ToastProvider><p>page</p></ToastProvider>);
  act(() => { toast("Moved to Trash", { action: { label: "Undo", onClick: () => undefined }, duration: 60_000 }); });
  await settle();
  expect(view.baseElement.textContent).toContain("Undo");
});

test("the next test's page does not show that toast", async () => {
  const view = render(<ToastProvider><p>page</p></ToastProvider>);
  await settle();
  expect(view.baseElement.textContent).not.toContain("Undo");
  expect(view.baseElement.querySelectorAll("button").length).toBe(0);
});

const startUrl = window.location.href;

test("a test moves the page to another address and ends without moving it back", () => {
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("http://localhost:3000/apps/video/clips");
  expect(window.location.origin).toBe("http://localhost:3000");
});

test("the next test starts at the address the first one started with", () => {
  expect(window.location.href).toBe(startUrl);
});

const startMatchMedia = window.matchMedia;

test("a test replaces window.matchMedia and ends without putting it back", () => {
  window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;
  expect(window.matchMedia).not.toBe(startMatchMedia);
});

test("the next test has the matchMedia the first one started with", () => {
  expect(window.matchMedia).toBe(startMatchMedia);
});

const storageKey = "shared-process-leak-check";
test("a test writes browser storage and finishes without removing it", () => {
  localStorage.setItem(storageKey, "left behind");
  sessionStorage.setItem(storageKey, "left behind");
  expect(localStorage.getItem(storageKey)).toBe("left behind");
});
test("the next test starts with its original browser storage", () => {
  expect(localStorage.getItem(storageKey)).toBeNull();
  expect(sessionStorage.getItem(storageKey)).toBeNull();
});

const nativeAudioContext = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
test("a test replaces AudioContext and finishes without restoring it", () => {
  (globalThis as unknown as { AudioContext?: unknown }).AudioContext = class {};
  expect((globalThis as unknown as { AudioContext?: unknown }).AudioContext).not.toBe(nativeAudioContext);
});
test("the next test has the original AudioContext", () => {
  expect((globalThis as unknown as { AudioContext?: unknown }).AudioContext).toBe(nativeAudioContext);
});

// TEST-POLLUTION-01: a test that swaps the storage object itself (a throwing getter, as a blocked browser has) must not hand it to the next file.
const storageDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage");
test("a test replaces window.localStorage with a blocked one and ends without putting it back", () => {
  Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
  expect(() => window.localStorage.getItem("x")).toThrow("blocked");
});
test("the next test has the browser storage the first one started with", () => {
  expect(Object.getOwnPropertyDescriptor(window, "localStorage")).toEqual(storageDescriptor);
  expect(() => window.localStorage.getItem("x")).not.toThrow();
});
