import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { MemoryRouter, useLocation } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { PackageAppHeaderActions, PackageAppHeaderLeft, PackageHeaderTourPrompt, publishPackageAppHeader, packageSearchQuery, packageSearchScope, sectionsBarEntries } from "./packageAppHeaderBar";
import { api } from "@/lib/api";
import { mock, spyOn } from "bun:test";

afterEach(() => { cleanup(); publishPackageAppHeader(null); mock.restore(); }); // a spy left on `api` leaks into every later file

test("package search keeps its URL query, then its arrived page state", () => {
  expect(packageSearchQuery("?q=seed+catalog", { q: "older" })).toBe("seed catalog");
  expect(packageSearchQuery("", { q: "channel search" })).toBe("channel search");
  expect(packageSearchQuery("", {})).toBe("");
  expect(packageSearchScope("Video", "channel search")).toEqual({ label: "Video", query: "channel search" });
});

test("create tour prompt displays once and persists dismissal for the person", async () => {
  const settings = spyOn(api, "settingsValues").mockResolvedValue([] as never);
  const save = spyOn(api, "setSetting").mockImplementation(async (_scope, key, value) => ({ key, value }) as never);
  const person = { id: "p1", role: "owner", age_band: "adult" } as never;
  const tours = [{ packageId: "video", tour: { id: "tour.video.create", version: 1 } as never }];
  const props = { state: { to: "/apps/video", label: "Video" }, person, pathname: "/apps/video/create", availableTours: tours, replay: () => true };
  const view = render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><PackageHeaderTourPrompt {...props} /></MemoryRouter></QueryClientProvider>);
  expect(await view.findByText("Take a quick tour")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Not now" }));
  await act(async () => { await Promise.resolve(); });
  expect(save).toHaveBeenCalledWith("person:p1", "tour.prompt.dismissed.video.create", true);
  expect(view.queryByText("Take a quick tour")).toBeNull();
  settings.mockRestore(); save.mockRestore();
});

test("create tour prompt is hidden on unrelated app pages and after a saved dismissal", async () => {
  spyOn(api, "settingsValues").mockResolvedValue([{ key: "tour.prompt.dismissed.video.create", value: true }] as never);
  const person = { id: "p2", role: "owner", age_band: "adult" } as never;
  const tours = [{ packageId: "video", tour: { id: "tour.video.create", version: 1 } as never }];
  const dismissed = render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><PackageHeaderTourPrompt state={{ to: "/apps/video", label: "Video" }} person={person} pathname="/apps/video/create" availableTours={tours} replay={() => true} /></MemoryRouter></QueryClientProvider>);
  await act(async () => { await Promise.resolve(); });
  expect(dismissed.queryByText("Take a quick tour")).toBeNull();
  cleanup();
  const otherPage = render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><PackageHeaderTourPrompt state={{ to: "/apps/video", label: "Video" }} person={person} pathname="/apps/video/library" availableTours={tours} replay={() => true} /></MemoryRouter></QueryClientProvider>);
  expect(otherPage.queryByText("Take a quick tour")).toBeNull();
});

test("the header launcher replays the available Video Create tour", () => {
  const replay = spyOn({ run: (_id: string) => true }, "run");
  const tour = { packageId: "video", tour: { id: "tour.video.create", version: 1 } as never };
  publishPackageAppHeader({ to: "/apps/video", label: "Video", availableTours: [tour], replayTour: (_pkg, id) => replay(id) });
  const view = render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><PackageAppHeaderActions /></MemoryRouter></QueryClientProvider>);
  fireEvent.click(view.getByRole("button", { name: "How it works" }));
  expect(replay).toHaveBeenCalledWith("tour.video.create");
});

test("detail page hides the center on a phone, ordinary pages retain it", () => {
  publishPackageAppHeader({ to: "/apps/audio", label: "Audio", detail: true });
  const detail = render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><PackageAppHeaderLeft /></MemoryRouter></QueryClientProvider>);
  expect(detail.getByTestId("app-header-center").className).toContain("max-sm:hidden");
  cleanup();
  publishPackageAppHeader({ to: "/apps/audio", label: "Audio" });
  const ordinary = render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><PackageAppHeaderLeft /></MemoryRouter></QueryClientProvider>);
  expect(ordinary.getByTestId("app-header-center").className).not.toContain("max-sm:hidden");
});

test("mode tabs are hidden below md", () => {
  publishPackageAppHeader({ to: "/apps/video", label: "Videos", header: { modes: [{ id: "browse", label: "Browse", icon: "play", page: "index" }, { id: "create", label: "Create", icon: "sparkles", page: "create" }] }, mode: "browse" });
  const header = render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><PackageAppHeaderLeft /></MemoryRouter></QueryClientProvider>);
  expect(header.container.querySelector("[data-slot='tabs']")?.className).toContain("max-md:hidden");
});

test("the Podcasts gear opens its existing settings area", () => {
  publishPackageAppHeader({ to: "/apps/podcasts", label: "Podcasts", settingsArea: "podcasts" });
  let path = "";
  function LocationProbe() { path = useLocation().pathname; return null; }
  const view = render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><PackageAppHeaderActions /><LocationProbe /></MemoryRouter></QueryClientProvider>);
  fireEvent.click(view.getByRole("button", { name: "Podcasts settings" }));
  expect(path).toBe("/settings/podcasts");
});

describe("sectionsBarEntries search", () => {
  const app = { to: "/apps/video", label: "Videos", icon: null, sections: [{ page: "library", label: "Library" }, { page: "search", label: "Search" }] };
  test("an app with a search page names it for the header and keeps it out of the bar", () => {
    const bar = sectionsBarEntries(app, "Videos", true);
    expect(bar.searchTo).toBe("/apps/video/search");
    expect(bar.entries.map((entry) => entry.label)).toEqual(["Videos", "Library"]);
    expect(sectionsBarEntries(app, "Videos", false).searchTo).toBeUndefined();
  });
  test("puts mode pages after the index while preserving section labels and icons", () => {
    const appWithCreate = { to: "/apps/video", label: "Videos", icon: null, sections: [{ page: "library", label: "Library", icon: "folder" }, { page: "create", label: "Make a video", icon: "film" }, { page: "search", label: "Search" }] };
    const bar = sectionsBarEntries(appWithCreate, "Videos", true, [{ page: "index" }, { page: "create" }]);
    expect(bar.entries.map((entry) => entry.to)).toEqual(["/apps/video", "/apps/video/create", "/apps/video/library"]);
    expect(bar.entries[1]).toMatchObject({ label: "Make a video", icon: "film" });
  });
  test("keeps manifest section order when no mode pages are given", () => {
    expect(sectionsBarEntries(app, "Videos", false).entries.map((entry) => entry.to)).toEqual(["/apps/video", "/apps/video/library"]);
  });
});
