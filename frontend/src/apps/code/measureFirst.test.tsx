// CODE-14 reach (frontend): the mode is in the picker with plain words, and the Changes tab shows the ledger and the not-verified list.
import { afterEach, expect, test } from "bun:test";
import { cleanup, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { codeComposerModes } from "./CodeThread";
import { MeasureLedger } from "./MeasureLedger";
import { modeHelp } from "./codeTranscript";

afterEach(() => cleanup());

test("the picker offers Measures first with a plain description", () => {
  const modes = codeComposerModes({ mode: "ask", onMode: () => undefined, tier: "standard", tiers: ["standard"], onTier: () => undefined }).modes;
  const row = modes.find((m) => m.id === "measure_first");
  expect(row?.label).toBe("Measures first");
  expect(row?.description).toMatch(/measures/i);
  expect(modeHelp("measure_first")).toBe(row!.description as string);
});

test("the ledger lists each entry and the not-verified list says why", () => {
  const view = renderWithQueryClient(<MeasureLedger ledger={{ entries: [{ n: 1, verb: "measure", text: "baseline fails", evidence: "exit 1" }, { n: 2, verb: "fix", text: "guard null" }] }} notVerified={[{ n: 2, text: "guard null", reason: "no verify after this fix" }]} />);
  const at = within(view.container);
  expect(at.getByText(/baseline fails/)).toBeTruthy();
  expect(at.getByText(/Not verified/)).toBeTruthy();
  expect(at.getByText(/guard null: no verify after this fix/)).toBeTruthy();
});

test("an empty ledger says nothing was measured", () => {
  const view = renderWithQueryClient(<MeasureLedger ledger={{ entries: [] }} notVerified={[]} />);
  expect(within(view.container).getByText(/Nothing was measured/)).toBeTruthy();
});

test("the message box's mode pill offers Full access only when the hub lists it", () => {
  const base = { mode: "ask" as const, onMode: () => undefined, tier: "standard" as const, tiers: ["standard" as const], onTier: () => undefined };
  expect(codeComposerModes(base).modes.map((m) => m.id)).not.toContain("full_access");
  expect(codeComposerModes({ ...base, fullAccess: true }).modes.map((m) => m.id)).toContain("full_access");
  expect(codeComposerModes({ ...base, mode: "full_access" }).modes.map((m) => m.id)).toContain("full_access");
});
