import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { useDraftFill } from "./useDraftFill";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

type Fields = { title: string; untouched: string };
type Draft = { title?: string };

function Harness({ request }: { request: (kind: "write" | "surprise") => Promise<Draft> }) {
  const [fields, setFields] = useState<Fields>({ title: "Before", untouched: "Keep" });
  const draft = useDraftFill({
    fields,
    setFields,
    request,
    apply: (current, value) => ({ next: { ...current, ...(value.title ? { title: value.title } : {}) }, previous: current }),
  });
  return <>
    <output>{fields.title}|{fields.untouched}</output>
    <button onClick={() => void draft.write()}>Write</button>
    <button onClick={() => void draft.surprise()}>Surprise</button>
    <button onClick={draft.undo}>Undo</button>
    <button onClick={draft.noteEdit}>Edit</button>
    <button onClick={draft.dismiss}>Dismiss</button>
    {draft.busy ? <p>Busy</p> : null}
    {draft.error ? <p>{draft.error}</p> : null}
    {draft.preview ? <p>Preview</p> : null}
    <output>{String(draft.undoAvailable)}</output>
  </>;
}

describe("useDraftFill", () => {
  test("write fills only supplied fields", async () => {
    const view = renderWithQueryClient(<Harness request={async () => ({ title: "Draft" })} />);
    fireEvent.click(view.getByText("Write"));
    expect(await view.findByText("Draft|Keep")).toBeTruthy();
  });

  test("undo restores the previous fields", async () => {
    const view = renderWithQueryClient(<Harness request={async () => ({ title: "Draft" })} />);
    fireEvent.click(view.getByText("Write"));
    await view.findByText("Draft|Keep");
    fireEvent.click(view.getByText("Undo"));
    expect(view.getByText("Before|Keep")).toBeTruthy();
  });

  test("the first edit after apply clears undo", async () => {
    const view = renderWithQueryClient(<Harness request={async () => ({ title: "Draft" })} />);
    fireEvent.click(view.getByText("Write"));
    await view.findByText("Draft|Keep");
    expect(view.getByText("true")).toBeTruthy();
    fireEvent.click(view.getByText("Edit"));
    expect(view.getByText("false")).toBeTruthy();
  });

  test("request error leaves fields untouched", async () => {
    const view = renderWithQueryClient(<Harness request={async () => { throw new Error("Could not write. Try again."); }} />);
    fireEvent.click(view.getByText("Write"));
    expect(await view.findByText("Could not write. Try again.")).toBeTruthy();
    expect(view.getByText("Before|Keep")).toBeTruthy();
  });

  test("double click while busy is ignored", async () => {
    let resolve!: (value: Draft) => void;
    const request = (_kind: "write" | "surprise") => new Promise<Draft>((done) => { resolve = done; });
    const view = renderWithQueryClient(<Harness request={request} />);
    fireEvent.click(view.getByText("Write"));
    fireEvent.click(view.getByText("Write"));
    expect(view.getByText("Busy")).toBeTruthy();
    resolve({ title: "Draft" });
    expect(await view.findByText("Draft|Keep")).toBeTruthy();
  });
});
