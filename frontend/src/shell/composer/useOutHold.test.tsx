import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup } from "@testing-library/react";
import { resetPickStore, setPick } from "@/shell/composer/composerPick";
import { useOutHold, type HeldAgent } from "@/shell/composer/useOutHold";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

beforeEach(resetPickStore);
afterEach(cleanup);

function Line({ codingOn = true, agent }: { codingOn?: boolean; agent?: HeldAgent }) {
  return <p>{useOutHold(codingOn, agent) ?? "free"}</p>;
}
const options = (used: number, resetsInMs: number | null) => ({ state: "ready", line: null, models: [], efforts: [], current: { model: null, effort: null }, limits: { windows: [{ window: "five_hour", label: "5h", used_percent: used, resets_at: resetsInMs === null ? null : new Date(Date.now() + resetsInMs).toISOString() }], exhausted: used >= 100 } });
const codexPick = () => setPick({ choice: { kind: "code", agent: "codex", model: "m", effort: "low" } });
const render = (props: Parameters<typeof Line>[0], data: unknown) => {
  const view = renderWithQueryClient(<Line {...props} />);
  act(() => { view.queryClient.setQueryData(["code-worker-options", "codex"], data); });
  return view;
};

describe("useOutHold (PREP-49)", () => {
  test("a kept pick of an out provider is held, with the reason and the reset time", async () => {
    codexPick();
    const view = render({}, options(100, 3_600_000));
    expect((await view.findByText(/Codex/)).textContent).toMatch(/^Codex is out of usage until .+\. Switch to Local to send now\.$/);
  });
  test("an unknown reset time is said, never made up", async () => {
    codexPick();
    const view = render({}, options(100, null));
    expect((await view.findByText(/Codex/)).textContent).toBe("Codex is out of usage and did not say when it resets. Switch to Local to send.");
  });
  test("Local, room left, coding off and a session on the local coder are never held", () => {
    for (const [props, data, pick] of [
      [{}, options(100, 3_600_000), false], [{}, options(60, 3_600_000), true], [{ codingOn: false }, options(100, 3_600_000), true], [{ agent: "local" }, options(100, 3_600_000), true],
    ] as const) {
      resetPickStore(); if (pick) codexPick();
      const view = render(props as never, data);
      expect(view.getByText("free")).toBeTruthy();
      cleanup();
    }
  });
  test("a session's own worker decides, whatever the pick says", async () => {
    const view = render({ agent: "codex" }, options(100, 3_600_000));
    expect((await view.findByText(/Codex is out/))).toBeTruthy();
  });
});
