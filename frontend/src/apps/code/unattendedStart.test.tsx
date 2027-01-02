// The start control for a run that works alone, and what a person reads the next morning.
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, renderHook, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { codeComposerModes } from "./CodeThread";
import { UnattendedTab } from "./UnattendedTab";
import { useSelfEditConfirm } from "./useSelfEditConfirm";

afterEach(() => cleanup());

const base = { mode: "ask" as const, onMode: () => undefined, tier: "standard" as const, tiers: ["standard" as const], onTier: () => undefined };

test("Works alone is offered only where a new run can start it, and keeps its name in a session that is in it", () => {
  expect(codeComposerModes(base).modes.map((m) => m.id)).not.toContain("unattended");
  const row = codeComposerModes({ ...base, unattended: true }).modes.find((m) => m.id === "unattended");
  expect(row?.label).toBe("Works alone");
  expect(row?.tone).toBe("risky");
  expect(codeComposerModes({ ...base, mode: "unattended" }).modes.map((m) => m.id)).toContain("unattended");
});

test("picking Works alone waits for a second yes", () => {
  const applied: string[] = [];
  const hook = renderHook(() => useSelfEditConfirm((m) => { applied.push(m); }));
  act(() => hook.result.current.pick("unattended"));
  expect(applied).toEqual([]);
});

test("the morning review says how the run ended and that nothing was pushed", () => {
  const done = renderWithQueryClient(<UnattendedTab branch="code/unattended-x" cycles={[{ passed: false }, { passed: true }]} state="idle" />);
  expect(within(done.container).getByText(/1 of 2 test cycles passed\. Nothing was pushed\./)).toBeTruthy();
  cleanup();
  const stopped = renderWithQueryClient(<UnattendedTab branch="code/unattended-x" cycles={[{ passed: false, reason: "Stopped after 3 failed cycles in a row. Nothing was pushed." }]} state="blocked" />);
  expect(within(stopped.container).getByText(/^Stopped after 3 failed cycles/)).toBeTruthy();
});
