import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { AdminContext } from "@/apps/chat/chatThreadContexts";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { ComposerVoiceControls, useVoiceCallReady } from "@/apps/chat/composerVoiceControls";
import { VoiceSessionProvider } from "@/apps/chat/voiceSessionContext";

afterEach(cleanup);

function stubEngines(roles: { id: string; state: string }[]): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/health")) {
      const usable = (id: string) => roles.some((r) => r.id === id && ["installed", "loaded", "ready"].includes(r.state));
      return Promise.resolve(Response.json({ voice_call_ready: usable("stt") && usable("tts"), engines: {} }));
    }
    if (url.includes("/api/engines")) {
      return Promise.resolve(
        Response.json({
          configured: roles.length > 0,
          roles: roles.map((r) => ({ id: r.id, label: r.id, wire: "chat", residency: "resident", endpoints: [], quality: [], sharesModelWith: null, state: { state: r.state, since: "2026-09-22T00:00:00.000Z" }, reason: null, model: null, check: { state: "not checked", at: null, reason: null, stale: false } })),
          engines: [],
          budget: null,
        }),
      );
    }
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

// VOICE-LIVE-03b (owner's ruling, 2026-09-23): the composer's own voice
// control is now just the waveform pill - no chevron, no voice list, no
// microphone menu, all moved to Settings' own VoiceCatalogSection.tsx
// (VoiceCatalogSection.test.tsx covers the readable-name rendering and
// the microphone group there instead).
describe("ComposerVoiceControls (HANDSFREE-01 (b); mounted via ComposerExtraEnd, VOICE-LIVE-01)", () => {
  // Not "no Stack configured" any more - VOICE-LIVE-01b (2026-09-23) made
  // that always answer with Home's own five real roles. An empty roles
  // list is now the overview-not-answered-yet case (the query's first
  // render, or a genuinely broken /api/engines) - readyRole() still has
  // to read that as not-ready, not crash.
  // CHAT-09: not-ready reads as a disabled pill carrying the reason, not as an absent row.
  test("disabled with the reason when the overview reports no roles at all", async () => {
    const restore = stubEngines([]);
    try {
      const view = renderWithQueryClient(<AdminContext.Provider value><ComposerVoiceControls /></AdminContext.Provider>);
      const button = await view.findByLabelText(/Start a voice conversation/);
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(button.getAttribute("aria-label")).toBe("Start a voice conversation. Voice is not set up on this hub yet.");
      expect(button.textContent).toContain("Voice is not set up on this hub yet.");
    } finally {
      restore();
    }
  });

  // CHAT-09: the one moment the row really is absent - before the health row has been read at all.
  test("absent only while the health row has not arrived yet", async () => {
    let releaseHealth: (value: Response) => void = () => {};
    const healthGate = new Promise<Response>((resolve) => { releaseHealth = resolve; });
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/health")) return healthGate;
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<AdminContext.Provider value><ComposerVoiceControls /></AdminContext.Provider>);
      expect(view.queryByLabelText(/Start a voice conversation/)).toBeNull();
      releaseHealth(Response.json({ voice_call_ready: true, engines: {} }));
      expect(await view.findByLabelText("Start a voice conversation")).toBeTruthy();
    } finally {
      globalThis.fetch = original;
    }
  });

  test("present when stt is ready and tts is installed but not loaded yet (a cold Stack)", async () => {
    const restore = stubEngines([
      { id: "stt", state: "installed" },
      { id: "tts", state: "installed" },
    ]);
    try {
      const view = renderWithQueryClient(<AdminContext.Provider value><ComposerVoiceControls /></AdminContext.Provider>);
      expect(await view.findByLabelText("Start a voice conversation")).toBeTruthy();
    } finally {
      restore();
    }
  });

  // Idle controls are quiet; the filled look (Send's own) means "on".
  test("the start-a-call button is quiet while idle and filled with aria-pressed while a call is open", async () => {
    const restore = stubEngines([{ id: "stt", state: "ready" }, { id: "tts", state: "ready" }]);
    try {
      const idle = renderWithQueryClient(<AdminContext.Provider value><VoiceSessionProvider value={{ open: false, setOpen: () => {} }}><ComposerVoiceControls /></VoiceSessionProvider></AdminContext.Provider>);
      const quiet = await idle.findByLabelText("Start a voice conversation");
      expect(quiet.getAttribute("data-variant")).toBe("ghost");
      expect(quiet.getAttribute("aria-pressed")).toBe("false");
      cleanup();
      const live = renderWithQueryClient(<AdminContext.Provider value><VoiceSessionProvider value={{ open: true, setOpen: () => {} }}><ComposerVoiceControls /></VoiceSessionProvider></AdminContext.Provider>);
      const on = await live.findByLabelText("Start a voice conversation");
      expect(on.getAttribute("data-variant")).toBe("default");
      expect(on.getAttribute("aria-pressed")).toBe("true");
    } finally {
      restore();
    }
  });

  // Owner, 2026-11-01: "I don't see the conversation icon any more." While a written reply (a long Thinking or
  // Max answer) ran, the button was absent, so the icon came and went. It stays, dimmed, and cannot start a call.
  test("stays visible but disabled while a written turn runs", async () => {
    const restore = stubEngines([{ id: "stt", state: "ready" }, { id: "tts", state: "ready" }]);
    try {
      const view = renderWithQueryClient(<AdminContext.Provider value><VoiceSessionProvider value={{ open: false, setOpen: () => {} }}><ComposerVoiceControls disabled /></VoiceSessionProvider></AdminContext.Provider>);
      const button = await view.findByLabelText("Start a voice conversation");
      expect((button as HTMLButtonElement).disabled).toBe(true);
    } finally {
      restore();
    }
  });

  for (const bad of ["offline", "notInstalled"]) {
    test(`disabled with the reason when tts is ${bad}`, async () => {
      const restore = stubEngines([
        { id: "stt", state: "ready" },
        { id: "tts", state: bad },
      ]);
      try {
        const view = renderWithQueryClient(<AdminContext.Provider value><ComposerVoiceControls /></AdminContext.Provider>);
        const button = await view.findByLabelText(/Start a voice conversation/);
        expect((button as HTMLButtonElement).disabled).toBe(true);
        expect(button.getAttribute("aria-label")).toBe("Start a voice conversation. Voice is not set up on this hub yet.");
      } finally {
        restore();
      }
    });
  }

  test("disabled with the reason when only stt is present and tts has no role", async () => {
    const restore = stubEngines([
      { id: "stt", state: "ready" },
    ]);
    try {
      const view = renderWithQueryClient(<AdminContext.Provider value><ComposerVoiceControls /></AdminContext.Provider>);
      const button = await view.findByLabelText(/Start a voice conversation/);
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(button.getAttribute("aria-label")).toBe("Start a voice conversation. Voice is not set up on this hub yet.");
    } finally {
      restore();
    }
  });

  test("present once both stt and tts roles are ready - the waveform pill, alone", async () => {
    const restore = stubEngines([
      { id: "stt", state: "ready" },
      { id: "tts", state: "ready" },
    ]);
    try {
      const view = renderWithQueryClient(<AdminContext.Provider value><ComposerVoiceControls /></AdminContext.Provider>);
      const waveform = await view.findByLabelText("Start a voice conversation");
      expect(waveform).toBeTruthy();
      // No chevron, no voice/microphone menu left on the composer -
      // VOICE-LIVE-03b moved both into Settings.
      expect(view.queryByLabelText("Choose a voice")).toBeNull();
    } finally {
      restore();
    }
  });
});

// MOBILE-LIVE-01: GET /api/engines is owner/admin only. Asked as an adult it
// is a 403 that the browser prints as a console error on every Chat visit.
describe("ComposerVoiceControls for someone who is not an owner or admin", () => {
  test("never asks the admin-only engines route", async () => {
    const restore = stubEngines([]);
    try {
      renderWithQueryClient(<ComposerVoiceControls />);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const enginesRequests = (globalThis.fetch as unknown as ReturnType<typeof mock>).mock.calls.filter(([input]) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
        return url.includes("/api/engines");
      });
      expect(enginesRequests).toHaveLength(0);
    } finally {
      restore();
    }
  });
});

// DOTS-CHAT-01: the chat header's Call button and the composer waveform share one gate.
describe("useVoiceCallReady (the Call gate)", () => {
  function Probe({ disabled, engineDown }: { disabled?: boolean; engineDown?: string }) {
    return <span data-testid="ready">{String(useVoiceCallReady(disabled, engineDown))}</span>;
  }
  const both = [{ id: "stt", state: "ready" }, { id: "tts", state: "ready" }];

  test("true once speech in and out are usable", async () => {
    const restore = stubEngines(both);
    try {
      const view = renderWithQueryClient(<AdminContext.Provider value><Probe /></AdminContext.Provider>);
      await waitFor(() => expect(view.getByTestId("ready").textContent).toBe("true"));
    } finally { restore(); }
  });

  test("false without speech out, while a turn runs (disabled) and with the engine down", async () => {
    const restore = stubEngines([{ id: "stt", state: "ready" }]);
    try {
      const view = renderWithQueryClient(<AdminContext.Provider value><Probe /></AdminContext.Provider>);
      await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
      expect(view.getByTestId("ready").textContent).toBe("false");
    } finally { restore(); }
    const again = stubEngines(both);
    try {
      const running = renderWithQueryClient(<AdminContext.Provider value><Probe disabled /></AdminContext.Provider>);
      await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
      expect(running.container.textContent).toBe("false");
      const down = renderWithQueryClient(<AdminContext.Provider value><Probe engineDown="Chat is unavailable" /></AdminContext.Provider>);
      expect(down.container.textContent).toBe("false");
    } finally { again(); }
  });

  test("true for someone who is not an admin too (the call gate reads the health row, not the admin-only engines route)", async () => {
    const restore = stubEngines(both);
    try {
      const view = renderWithQueryClient(<AdminContext.Provider value={false}><Probe /></AdminContext.Provider>);
      await waitFor(() => expect(view.getByTestId("ready").textContent).toBe("true"));
    } finally { restore(); }
  });
});
