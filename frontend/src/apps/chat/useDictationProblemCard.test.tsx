import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { useDictationProblemCard } from "@/apps/chat/useDictationProblemCard";
import { setDictationProblem } from "@/lib/voice/dictationProblem";
import { createSttDictationAdapter } from "@/lib/voice/sttDictationAdapter";
import type { SttSocketHandlers } from "@/lib/voice/sttSocket";

afterEach(() => {
  cleanup();
  setDictationProblem("");
});

function Probe() {
  const card = useDictationProblemCard();
  return card ? <StatusCard {...card} /> : null;
}

describe("useDictationProblemCard", () => {
  test("a dictation failure shows as a problem card that can be closed", () => {
    let handlers: SttSocketHandlers | null = null;
    const adapter = createSttDictationAdapter({
      createSocket: (h) => {
        handlers = h;
        return { sendAudio: () => {}, close: () => {} };
      },
      turnSchedulerRef: { current: null },
      onFinalReady: () => {},
    });
    const view = render(<Probe />);
    expect(view.queryByRole("alert")).toBeNull();
    act(() => {
      adapter.listen();
      (handlers as SttSocketHandlers | null)?.onMessage({ t: "error", v: "Home can't hear you right now. Type your message instead." });
    });
    expect(view.getByRole("alert").textContent).toContain("Type your message instead.");
    fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
    expect(view.queryByRole("alert")).toBeNull();
  });
});
