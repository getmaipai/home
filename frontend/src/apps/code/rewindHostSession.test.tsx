// Review fix 3: the rewind confirm Dialog belongs to the session that asked; switching the open session closes it.
import { useEffect, useState } from "react";
import { afterEach, expect, test } from "bun:test";
import { act, cleanup } from "@testing-library/react";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { MemoryRouter } from "react-router-dom";
import { RewindHost, REWIND_EVENT } from "./CodeRewind";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

function Host({ id: first }: { id: string }) {
  const [id, setId] = useState(first);
  useEffect(() => { const on = (e: Event) => setId((e as CustomEvent<string>).detail); window.addEventListener("test:switch", on); return () => window.removeEventListener("test:switch", on); }, []);
  const runtime = useLocalRuntime({ run: async function* () { yield { content: [] }; } } as unknown as ChatModelAdapter);
  return <MemoryRouter><AssistantRuntimeProvider runtime={runtime}><RewindHost sessionId={id} /></AssistantRuntimeProvider></MemoryRouter>;
}

test("a Dialog asked for session A does not show for session B after the session changes", async () => {
  globalThis.fetch = (async () => Response.json({ files: [], count: 0, thread_only: true })) as never;
  const view = renderWithQueryClient(<Host id="csess-a" />);
  act(() => { window.dispatchEvent(new CustomEvent(REWIND_EVENT, { detail: { sessionId: "csess-a", messageId: "m1", kind: "rewind" } })); });
  await view.findByRole("dialog");
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  act(() => { window.dispatchEvent(new CustomEvent("test:switch", { detail: "csess-b" })); });
  expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
});
