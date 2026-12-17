import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { StorageLocations } from "@/lib/api";
import { StorageLocationsSection } from "@/shell/pages/StorageLocationsSection";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(() => {
  cleanup();
});

const LOCATIONS: StorageLocations = {
  classes: [
    { id: "chats", title: "Chats", level: "basic", folder: "/data/chats", source: "record", available: true, sizeBytes: 3 * 1024 ** 3, drive: "/mnt/archive" },
    { id: "media", title: "Photos and videos", level: "basic", folder: "/data/media", source: "record", available: false, sizeBytes: 0, drive: null },
    { id: "models", title: "Model weights", level: "advanced", folder: "/data/models", source: "env", available: true, sizeBytes: 40 * 1024 ** 3, drive: "/mnt/archive" },
    { id: "scratch", title: "Scratch space", level: "expert", folder: "/var/tmp/home", source: "default", available: true, sizeBytes: 512 * 1024 ** 2, drive: null },
  ],
  disks: [
    { mountPoint: "/mnt/archive", label: "Archive", filesystem: "ext4", kind: "external", freeBytes: 120 * 1024 ** 3, warnings: ["Read speed dropped on this drive."] },
    { mountPoint: "/", label: "", filesystem: "btrfs", kind: "internal", freeBytes: null, warnings: [] },
  ],
};

function mockFetch(locations: StorageLocations | { status: number }) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/storage/locations")) {
      if ("status" in locations) return Promise.resolve(new Response(JSON.stringify({ error: "Something broke" }), { status: locations.status }));
      return Promise.resolve(Response.json(locations));
    }
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

describe("StorageLocationsSection", () => {
  test("shows the basic folders, hides advanced and expert ones until Show all folders is pressed", async () => {
    const restore = mockFetch(LOCATIONS);
    try {
      const view = renderWithQueryClient(<StorageLocationsSection />);
      await waitFor(() => expect(view.getByText("Where your data is kept")).toBeTruthy());
      // Every cell is drawn twice by the kit's table (the wide row and the narrow card), so a text that
      // appears in more than one column needs the All variant.
      await waitFor(() => expect(view.getAllByText("Chats").length).toBeGreaterThan(0));
      expect(view.getAllByText("Photos and videos").length).toBeGreaterThan(0);
      expect(view.queryByText("Model weights")).toBeNull();
      expect(view.queryByText("Scratch space")).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Show all folders" }));
      await waitFor(() => expect(view.getAllByText("Model weights").length).toBeGreaterThan(0));
      expect(view.getAllByText("Scratch space").length).toBeGreaterThan(0);
      expect(view.queryByRole("button", { name: "Show all folders" })).toBeNull();
    } finally {
      restore();
    }
  });

  test("names the drive a folder sits on and says Not connected when it has none", async () => {
    const restore = mockFetch(LOCATIONS);
    try {
      const view = renderWithQueryClient(<StorageLocationsSection />);
      await waitFor(() => expect(view.getAllByText("Chats").length).toBeGreaterThan(0));
      // The disk's own label appears in both tables: once as the drive row, once as the folder's drive cell.
      expect(view.getAllByText("Archive").length).toBeGreaterThanOrEqual(4);
      expect(view.getAllByText("Not connected").length).toBeGreaterThan(0);
      expect(document.body.textContent).toContain("/data/media");
    } finally {
      restore();
    }
  });

  test("draws each table with its caption, the drive kind, free space and the drive warning", async () => {
    const restore = mockFetch(LOCATIONS);
    try {
      const view = renderWithQueryClient(<StorageLocationsSection />);
      await waitFor(() => expect(view.getAllByText("Chats").length).toBeGreaterThan(0));
      const tables = [...document.querySelectorAll('[role="table"]')];
      expect(tables.map((table) => table.getAttribute("aria-label"))).toEqual(["Drives", "Folders"]);
      expect(view.getAllByText("external").length).toBeGreaterThan(0);
      expect(document.body.textContent).toContain("120 GB");
      // A disk whose free space the hub did not report reads Unknown, never a bare blank cell.
      expect(view.getAllByText("Unknown").length).toBeGreaterThan(0);
      expect(view.getAllByText("Read speed dropped on this drive.").length).toBeGreaterThan(0);
      fireEvent.click(view.getByRole("button", { name: "Show all folders" }));
      await waitFor(() => expect(view.getAllByText("Model weights").length).toBeGreaterThan(0));
      expect(document.body.textContent).toContain("/data/models");
    } finally {
      restore();
    }
  });

  test("says the list did not load and to reload the page when the request fails", async () => {
    const restore = mockFetch({ status: 500 });
    try {
      const view = renderWithQueryClient(<StorageLocationsSection />);
      await waitFor(() => expect(view.getByText("The list of places your data is kept did not load. Reload the page and try again.")).toBeTruthy());
    } finally {
      restore();
    }
  });
});