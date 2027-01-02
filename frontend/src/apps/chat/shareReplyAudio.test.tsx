import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { waitFor } from "@testing-library/react";
import { notify } from "@/lib/notify";
import * as replyAudio from "@/lib/replyAudio";
import { shareReplyAudio } from "@/apps/chat/shareReplyAudio";

const spies: { mockRestore: () => void }[] = [];
afterEach(() => { spies.splice(0).forEach((spy) => spy.mockRestore()); });

describe("share a reply as audio", () => {
  test("when the file is ready a button offers it; a browser that cannot share files saves it", async () => {
    const saved: string[] = [];
    const click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
    const make = spyOn(replyAudio, "makeReplyAudio").mockResolvedValue(new Blob(["x"], { type: "audio/wav" }));
    const success = spyOn(notify, "success").mockImplementation((() => "id") as never);
    spies.push(click, make, success);
    await shareReplyAudio("Hello.");
    const action = success.mock.calls[0]![1]!.action!;
    expect(action.label).toBe("Download");
    action.onClick();
    await waitFor(() => expect(saved).toEqual(["reply.wav"]));
  });

  test("a failure says what went wrong and what to do", async () => {
    const make = spyOn(replyAudio, "makeReplyAudio").mockRejectedValue(new Error("boom"));
    const problem = spyOn(notify, "problem").mockImplementation((() => "id") as never);
    spies.push(make, problem);
    await shareReplyAudio("Hello.");
    expect(problem.mock.calls[0]![0]).toBe("Home could not make the audio. Check that voice is ready, then try again.");
  });
});
