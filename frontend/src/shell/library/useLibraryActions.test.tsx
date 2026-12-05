import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, renderHook, act } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { useToast } from "@maipai/ui/src/primitives/Toast";
import { createQueryClient } from "@/lib/queryClient";
import { api } from "@/lib/api";
import { useLibraryActions } from "./useLibraryActions";

afterEach(cleanup);

test("trash offers an eight second Undo that restores the same ids", async () => {
  const trash = mock(async () => ({ id: "f1", deleted_at: "2026-12-04T00:00:00Z", trash_until: "2027-01-03T00:00:00Z" }));
  const restore = mock(async () => ({ success: true }));
  const originalTrash = api.trashLibraryFile;
  const originalRestore = api.restoreLibraryFile;
  api.trashLibraryFile = trash;
  api.restoreLibraryFile = restore;
  let pushed: { text: string; options?: { duration?: number; action?: { label: string; onSelect: () => void } } } | undefined;
  function CaptureToast() {
    const toast = useToast();
    const originalPush = toast.push;
    Object.defineProperty(toast, "push", { configurable: true, value: (text: string, options?: typeof pushed extends { options?: infer T } ? T : never) => { pushed = { text, options }; originalPush(text, options); } });
    return null;
  }
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={queryClient}><ToastProvider><CaptureToast />{children}</ToastProvider></QueryClientProvider>;
  try {
    const { result } = renderHook(() => useLibraryActions("me"), { wrapper });
    await act(async () => { await result.current.trash([{ id: "f1", owner: { id: "me" } }, { id: "f2", owner: { id: "me" } }] as never); });
    expect(pushed?.text).toBe("Moved to Trash");
    expect(pushed?.options?.duration).toBe(8000);
    expect(pushed?.options?.action?.label).toBe("Undo");
    await act(async () => { pushed?.options?.action?.onSelect(); await Promise.resolve(); });
    expect(restore).toHaveBeenNthCalledWith(1, "f1");
    expect(restore).toHaveBeenNthCalledWith(2, "f2");
  } finally {
    api.trashLibraryFile = originalTrash;
    api.restoreLibraryFile = originalRestore;
  }
});

test("bulk favorite and collection actions loop once per eligible owned item", async () => {
  const original = api.appAction;
  const action = mock(async () => ({ ok: true }));
  api.appAction = action as typeof api.appAction;
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={queryClient}><ToastProvider>{children}</ToastProvider></QueryClientProvider>;
  try {
    const { result } = renderHook(() => useLibraryActions("me"), { wrapper });
    await act(async () => { await result.current.favorite([{ id: "v1", kind: "video", owner: { id: "me" } }, { id: "i1", kind: "image", owner: { id: "me" } }] as never); });
    expect(action).toHaveBeenNthCalledWith(1, "video", "favorite", { id: "v1", favorite: true });
    action.mockClear();
    await act(async () => { await result.current.moveToCollection([{ id: "i1", kind: "image", owner: { id: "me" } }, { id: "v1", kind: "video", owner: { id: "me" } }] as never, "c1"); });
    expect(action).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenCalledWith("image", "add-to-collection", { collection_id: "c1", file_id: "i1" });
  } finally { api.appAction = original; }
});

test("bulk favorite sets image and video favorites through each app route", async () => {
  const original = api.appAction;
  const action = mock(async () => ({ ok: true }));
  api.appAction = action as typeof api.appAction;
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={createQueryClient()}><ToastProvider>{children}</ToastProvider></QueryClientProvider>;
  try {
    const { result } = renderHook(() => useLibraryActions("me"), { wrapper });
    await act(async () => { await result.current.favorite([
      { id: "i1", kind: "image", owner: { id: "me" } },
      { id: "i2", kind: "image", owner: { id: "me" } },
    ] as never, true); });
    expect(action).toHaveBeenNthCalledWith(1, "image", "favorite", { id: "i1", favorite: true });
    expect(action).toHaveBeenNthCalledWith(2, "image", "favorite", { id: "i2", favorite: true });
    action.mockClear();
    await act(async () => { await result.current.favorite([{ id: "i1", kind: "image", owner: { id: "me" } }] as never, false); });
    expect(action).toHaveBeenCalledWith("image", "favorite", { id: "i1", favorite: false });
  } finally { api.appAction = original; }
});
