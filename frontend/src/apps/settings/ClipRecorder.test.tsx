import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";

import { ClipRecorder } from "@/apps/settings/ClipRecorder";
const convert = async () => new Blob(["RIFFfake"], { type: "audio/wav" });

class FakeRecorder {
  static last: FakeRecorder | null = null;
  mimeType = "audio/webm"; ondataavailable: ((e: { data: Blob }) => void) | null = null; onstop: (() => void) | null = null;
  constructor() { FakeRecorder.last = this; }
  start() {}
  stop() { this.ondataavailable?.({ data: new Blob(["x"], { type: "audio/webm" }) }); this.onstop?.(); }
}
const track = { stop: mock(() => {}) };
const original = { recorder: (globalThis as { MediaRecorder?: unknown }).MediaRecorder, media: navigator.mediaDevices };
beforeEach(() => {
  (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeRecorder;
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
});
afterEach(() => { cleanup(); (globalThis as { MediaRecorder?: unknown }).MediaRecorder = original.recorder; Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: original.media }); });

describe("ClipRecorder (VOICES-04)", () => {
  test("record then stop hands over a WAV file, since the engine reads WAV, MP3 and FLAC only", async () => {
    const clips: File[] = [];
    const view = render(<ClipRecorder convert={convert} onClip={(file) => clips.push(file)} />);
    fireEvent.click(view.getByRole("button", { name: /Record/ }));
    fireEvent.click(await view.findByRole("button", { name: /Stop/ }));
    await waitFor(() => expect(clips).toHaveLength(1));
    expect(clips[0]!.name.endsWith(".wav")).toBe(true);
    expect(clips[0]!.type).toBe("audio/wav");
    expect(track.stop).toHaveBeenCalled();
  });
  test("a blocked microphone says what to do", async () => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => { throw new Error("denied"); } } });
    const view = render(<ClipRecorder onClip={() => {}} />);
    fireEvent.click(view.getByRole("button", { name: /Record/ }));
    expect(await view.findByText(/Microphone access is unavailable/)).toBeTruthy();
  });
});
