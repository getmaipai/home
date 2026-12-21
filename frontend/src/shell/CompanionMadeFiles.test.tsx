import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CompanionMadeFiles } from "./CompanionMadeFiles";

afterEach(() => { cleanup(); mock.restore(); });

const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CompanionMadeFiles companionId="companion-1" companionName="Tessa" /></QueryClientProvider>);

test("lists only what this companion made", async () => {
  const activity = spyOn(api, "companionActivity").mockResolvedValue({ activity: [
    { id: "p", kind: "picture", title: "Made a picture", state: "done", created_at: "2026-01-02T00:00:00.000Z", updated_at: "2026-01-02T00:00:00.000Z" },
    { id: "c", kind: "chat", title: "A chat", state: "done", created_at: "2026-01-02T00:00:00.000Z", updated_at: "2026-01-02T00:00:00.000Z" },
    { id: "q", kind: "video", title: "Still making", state: "running", created_at: "2026-01-02T00:00:00.000Z", updated_at: "2026-01-02T00:00:00.000Z" },
  ] } as never);
  const view = show();
  expect(await view.findByText("Made a picture")).toBeTruthy();
  expect(view.getByText("Made by Tessa")).toBeTruthy();
  expect(view.queryByText("A chat")).toBeNull();
  expect(view.queryByText("Still making")).toBeNull();
  expect(activity).toHaveBeenCalledWith("companion-1");
});

test("shows nothing when this companion has made nothing", async () => {
  spyOn(api, "companionActivity").mockResolvedValue({ activity: [] } as never);
  const view = show();
  await new Promise((done) => setTimeout(done, 20));
  expect(view.queryByText("Made by Tessa")).toBeNull();
});
