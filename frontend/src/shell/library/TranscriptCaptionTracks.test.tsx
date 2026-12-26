import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { Transcript } from "@maipai/spec/gen/ts/transcript.js";
import { transcriptApi, type CaptionTrackSummary } from "@/lib/transcriptApi";
import { CaptionTracks } from "./TranscriptCaptionTracks";

const transcript = { id: "tx-1", current_revision: 1 } as Transcript;

describe("CaptionTracks labels", () => {
  afterEach(cleanup);

  test("an unnamed language and the track actions still render their labels", async () => {
    const track = { id: "t1", language: "und", translated: false, needs_refreshing: true } as CaptionTrackSummary;
    const a = spyOn(transcriptApi, "captionTracks").mockResolvedValue([track]);
    const b = spyOn(transcriptApi, "translationLanguages").mockResolvedValue([]);
    const view = render(<CaptionTracks transcript={transcript} />);
    await waitFor(() => expect(view.getByText("Unknown language")).toBeTruthy());
    expect(view.getByLabelText("Burn Unknown language captions into video")).toBeTruthy();
    expect(view.getByLabelText("Refresh Unknown language captions")).toBeTruthy();
    a.mockRestore();
    b.mockRestore();
  });
});
