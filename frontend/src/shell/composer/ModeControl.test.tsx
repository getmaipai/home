import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ModeControl } from "./ModeControl";
import { DEFAULT_PICK, FULL_ACCESS_AVAILABLE, PERMISSION_MODES, readPick } from "./composerPick";

afterEach(cleanup);
const open = (view: ReturnType<typeof render>) => fireEvent.pointerDown(view.getByRole("button", { name: /session mode/i }), { button: 0, ctrlKey: false });

describe("ModeControl", () => {
  test("Full access waits on the backend: it is off, and the control offers only the three modes the hub accepts", async () => {
    expect(FULL_ACCESS_AVAILABLE).toBe(false);
    expect(PERMISSION_MODES).toEqual(["plan", "ask", "auto_edit"]);
    const view = render(<ModeControl mode="ask" onMode={() => {}} />);
    open(view);
    for (const label of ["Plan", "Asks first", "Auto-accept edits"]) expect(await view.findByRole("menuitemradio", { name: new RegExp(label) })).toBeTruthy();
    expect(view.getAllByRole("menuitemradio").length).toBe(3);
    expect(view.queryByRole("menuitemradio", { name: /Full access/ })).toBeNull();
    expect(view.getByText(/plans and makes no edits/i)).toBeTruthy();
  });
  test("each description says what the hub really does: Auto-accept edits also runs commands", async () => {
    const view = render(<ModeControl mode="ask" onMode={() => {}} />);
    open(view);
    expect(await view.findByText("Edits files and runs commands without asking.")).toBeTruthy();
    expect(view.queryByText(/commands still ask/i)).toBeNull();
  });
  test("Full access is never the default and never restored from storage", () => {
    expect(DEFAULT_PICK.permission).not.toBe("full_access");
    const store = { getItem: () => JSON.stringify({ choice: { kind: "auto" }, permission: "full_access" }) };
    expect(readPick(store, "p1", true).permission).toBe("ask");
  });
  test("Full access shows a one-line warning and applies only after a second confirm tap", async () => {
    const picked: string[] = [];
    const view = render(<ModeControl mode="ask" fullAccess onMode={(mode) => picked.push(mode)} />);
    open(view);
    fireEvent.click(await view.findByRole("menuitemradio", { name: /Full access/ }));
    expect(picked).toEqual([]);
    expect(await view.findByText("Full access lets the agent run any command without asking.")).toBeTruthy();
    fireEvent.click(view.getByRole("menuitem", { name: /Allow full access/ }));
    expect(picked).toEqual(["full_access"]);
  });
  test("cancelling the warning leaves the mode alone", async () => {
    const picked: string[] = [];
    const view = render(<ModeControl mode="ask" fullAccess onMode={(mode) => picked.push(mode)} />);
    open(view);
    fireEvent.click(await view.findByRole("menuitemradio", { name: /Full access/ }));
    fireEvent.click(await view.findByRole("menuitem", { name: /Keep asking/ }));
    expect(picked).toEqual([]);
  });
  test("switching mid-session reports the other modes at once", async () => {
    const picked: string[] = [];
    const view = render(<ModeControl mode="ask" fullAccess onMode={(mode) => picked.push(mode)} />);
    open(view);
    fireEvent.click(await view.findByRole("menuitemradio", { name: /Auto-accept edits/ }));
    expect(picked).toEqual(["auto_edit"]);
  });
});
