import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ModeControl } from "./ModeControl";
import { DEFAULT_PICK, PERMISSION_MODES, readPick } from "./composerPick";

afterEach(cleanup);
const open = (view: ReturnType<typeof render>) => fireEvent.pointerDown(view.getByRole("button", { name: /session mode/i }), { button: 0, ctrlKey: false });

describe("ModeControl", () => {
  test("offers the four modes with plain labels and a one-line description each", async () => {
    const view = render(<ModeControl mode="ask" onMode={() => {}} />);
    open(view);
    for (const label of ["Plan", "Asks first", "Auto-accept edits", "Full access"]) expect(await view.findByRole("menuitemradio", { name: new RegExp(label) })).toBeTruthy();
    expect(view.getAllByRole("menuitemradio").length).toBe(4);
    expect(view.getByText(/plans and makes no edits/i)).toBeTruthy();
  });
  test("Full access is never the default, never restored from storage, and is listed last", () => {
    expect(DEFAULT_PICK.permission).not.toBe("full_access");
    expect(PERMISSION_MODES[PERMISSION_MODES.length - 1]).toBe("full_access");
    const store = { getItem: () => JSON.stringify({ choice: { kind: "auto" }, permission: "full_access" }) };
    expect(readPick(store, "p1", true).permission).toBe("ask");
  });
  test("Full access shows a one-line warning and applies only after a second confirm tap", async () => {
    const picked: string[] = [];
    const view = render(<ModeControl mode="ask" onMode={(mode) => picked.push(mode)} />);
    open(view);
    fireEvent.click(await view.findByRole("menuitemradio", { name: /Full access/ }));
    expect(picked).toEqual([]);
    expect(await view.findByText("Full access lets the agent run any command without asking.")).toBeTruthy();
    fireEvent.click(view.getByRole("menuitem", { name: /Allow full access/ }));
    expect(picked).toEqual(["full_access"]);
  });
  test("cancelling the warning leaves the mode alone", async () => {
    const picked: string[] = [];
    const view = render(<ModeControl mode="ask" onMode={(mode) => picked.push(mode)} />);
    open(view);
    fireEvent.click(await view.findByRole("menuitemradio", { name: /Full access/ }));
    fireEvent.click(await view.findByRole("menuitem", { name: /Keep asking/ }));
    expect(picked).toEqual([]);
  });
  test("switching mid-session reports the other modes at once", async () => {
    const picked: string[] = [];
    const view = render(<ModeControl mode="ask" onMode={(mode) => picked.push(mode)} />);
    open(view);
    fireEvent.click(await view.findByRole("menuitemradio", { name: /Auto-accept edits/ }));
    expect(picked).toEqual(["auto_edit"]);
  });
});
