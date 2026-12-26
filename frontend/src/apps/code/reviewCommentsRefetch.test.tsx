// Review fix 2: reopening the Changes tab reads the host's review comments again (no 60 s hold), and nothing polls.
import { afterEach, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createQueryClient } from "@/lib/queryClient";
import { useReviewComments } from "./ReviewComments";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const session = { id: "csess-1", title: "t", pull_request: { url: "https://git.example.com/o/r/pull/12", number: 12, draft: false } } as never;
function Probe() { useReviewComments(session); return null; }

test("a second mount inside a minute fetches the comments again", async () => {
  let reads = 0;
  globalThis.fetch = (async () => { reads++; return Response.json({ comments: [] }); }) as never;
  const client = createQueryClient();
  const tree = () => <QueryClientProvider client={client}><Probe /></QueryClientProvider>;
  const first = render(tree());
  await waitFor(() => expect(reads).toBe(1));
  first.unmount();
  render(tree());
  await waitFor(() => expect(reads).toBe(2));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(reads).toBe(2);
});
