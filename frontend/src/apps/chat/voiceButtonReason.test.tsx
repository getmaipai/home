import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { AdminContext } from "@/apps/chat/chatThreadContexts";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { ComposerVoiceControls } from "@/apps/chat/composerVoiceControls";

// CHAT-09: the composer's voice button stays on the bar, disabled, with one plain reason per cause.
const realFetch = globalThis.fetch;
const realSecure = Object.getOwnPropertyDescriptor(window, "isSecureContext");
const realPermissions = Object.getOwnPropertyDescriptor(navigator, "permissions");

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  if (realSecure) Object.defineProperty(window, "isSecureContext", realSecure);
  else Reflect.deleteProperty(window, "isSecureContext");
  if (realPermissions) Object.defineProperty(navigator, "permissions", realPermissions);
  else Reflect.deleteProperty(navigator, "permissions");
});

function stubHealth(voiceCallReady: boolean) {
  globalThis.fetch = mock(() => Promise.resolve(Response.json({ voice_call_ready: voiceCallReady, engines: {} }))) as unknown as typeof fetch;
}
function stubSecure(secure: boolean) {
  Object.defineProperty(window, "isSecureContext", { value: secure, configurable: true });
}
function stubMic(state: string) {
  Object.defineProperty(navigator, "permissions", { value: { query: () => Promise.resolve({ state, addEventListener() {}, removeEventListener() {} }) }, configurable: true });
}

async function openBar(props: { voiceOff?: boolean } = {}) {
  const view = renderWithQueryClient(<AdminContext.Provider value><ComposerVoiceControls {...props} /></AdminContext.Provider>);
  return { view, button: (await view.findByLabelText(/Start a voice conversation/)) as HTMLButtonElement };
}
function expectReason(button: HTMLButtonElement, reason: string) {
  expect(button.disabled).toBe(true);
  expect(button.getAttribute("aria-label")).toBe(`Start a voice conversation. ${reason}`);
  expect(button.textContent).toContain(reason);
}

describe("composer voice button reasons (CHAT-09)", () => {
  test("voice off for the profile", async () => {
    stubHealth(true); stubSecure(true); stubMic("granted");
    expectReason((await openBar({ voiceOff: true })).button, "Voice is off for your profile.");
  });
  test("insecure address", async () => {
    stubHealth(true); stubSecure(false); stubMic("granted");
    expectReason((await openBar()).button, "This browser blocks the microphone on this address. Use the secure address.");
  });
  test("hub voice not ready", async () => {
    stubHealth(false); stubSecure(true); stubMic("granted");
    expectReason((await openBar()).button, "Voice is not set up on this hub yet.");
  });
  test("microphone permission blocked", async () => {
    stubHealth(true); stubSecure(true); stubMic("denied");
    const { button, view } = await openBar();
    await view.findByText(/Microphone permission is blocked/);
    expectReason(button, "Microphone permission is blocked.");
  });
  test("enabled path unchanged", async () => {
    stubHealth(true); stubSecure(true); stubMic("granted");
    const { button } = await openBar();
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-label")).toBe("Start a voice conversation");
  });
});
