import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClientProvider, useQuery, type QueryClient } from "@tanstack/react-query";
import { createQueryClient, DEFAULT_STALE_MS } from "@/lib/queryClient";
import { noteWrite } from "@/lib/writeSignal";

afterEach(cleanup);

function Reader({ read }: { read: () => Promise<string> }) {
  const query = useQuery({ queryKey: ["ui-speed-probe"], queryFn: read });
  return <span>{query.data ?? "loading"}</span>;
}
const mount = (client: QueryClient, read: () => Promise<string>) => render(<QueryClientProvider client={client}><Reader read={read} /></QueryClientProvider>);

describe("createQueryClient (UI-SPEED-01)", () => {
  test("a screen opened again within the window reuses the answer it already has", async () => {
    const client = createQueryClient();
    let calls = 0;
    const read = async () => { calls += 1; return "answer"; };
    const first = mount(client, read);
    await waitFor(() => expect(first.getByText("answer")).toBeTruthy());
    first.unmount();
    const second = mount(client, read);
    await waitFor(() => expect(second.getByText("answer")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(1);
    expect(DEFAULT_STALE_MS).toBeGreaterThanOrEqual(30_000);
    expect(DEFAULT_STALE_MS).toBeLessThanOrEqual(60_000);
  });

  test("a window coming back into focus does not refetch every read", () => {
    expect(createQueryClient().getDefaultOptions().queries?.refetchOnWindowFocus).toBe(false);
  });

  test("after the person changes something, the next screen asks Home again", async () => {
    const client = createQueryClient();
    let calls = 0;
    const read = async () => { calls += 1; return `answer ${calls}`; };
    const first = mount(client, read);
    await waitFor(() => expect(first.getByText("answer 1")).toBeTruthy());
    first.unmount();
    noteWrite("/api/settings/person:1/some.key", "PUT");
    const second = mount(client, read);
    await waitFor(() => expect(second.getByText("answer 2")).toBeTruthy());
  });

  test("a read or a heartbeat is not a change", async () => {
    const client = createQueryClient();
    let calls = 0;
    const read = async () => { calls += 1; return "answer"; };
    const first = mount(client, read);
    await waitFor(() => expect(first.getByText("answer")).toBeTruthy());
    first.unmount();
    noteWrite("/api/engines", "GET");
    noteWrite("/api/notifications/closed-push/presence", "POST");
    const second = mount(client, read);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(second.getByText("answer")).toBeTruthy();
    expect(calls).toBe(1);
  });
});
