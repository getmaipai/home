import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { SettingsHomePage } from "@/shell/pages/settings/SettingsHomePage";
import { makePerson, mockHome, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";

let fixture: HomeFixture | null = null;
afterEach(() => { cleanup(); fixture?.restore(); fixture = null; });

function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname}</output>; }
function open(role: "owner" | "admin" | "adult" | "teen" | "child", attention: Parameters<typeof mockHome>[0] extends infer P ? P extends { attention?: infer A } ? A : never : never = { items: [], areas: {} }) {
  fixture = mockHome({ attention });
  return renderWithQueryClient(<MemoryRouter initialEntries={["/settings"]}><Location /><Routes><Route path="settings" element={<SettingsHomePage person={makePerson(role)} />} /></Routes></MemoryRouter>);
}

test("Settings home shows attention items and the empty state, with spec area links", async () => {
  const view = open("owner", { items: [{ id: "search", kind: "missing", area: "search", title: "Web search has no address.", line: "Home cannot reach search.", action: { label: "Set up web search", href: "/settings/ai-media/search" } }], areas: { search: { state: "missing", summary: "Set up web search" } } });
  expect(await view.findByText("Web search has no address.")).toBeTruthy();
  expect(view.getByText("Needs attention · 1")).toBeTruthy();
  const rowLinks = view.getAllByRole("link", { name: "AI and media" });
  expect(rowLinks.every((link) => link.getAttribute("href") === "/settings/ai-media")).toBe(true);
  expect(rowLinks.some((link) => link.textContent?.includes("Set up web search"))).toBe(true);
  cleanup(); fixture?.restore(); fixture = null;
  const empty = open("owner");
  expect(await empty.findByText("Everything is fine.")).toBeTruthy();
  expect(empty.getByText("Checked just now.")).toBeTruthy();
});

test("non-admin sees personal areas without the household group", async () => {
  const view = open("adult");
  await waitFor(() => expect(view.getAllByRole("link", { name: "Account" }).length).toBeGreaterThan(0));
  expect(view.queryByRole("heading", { name: "Home" })).toBeNull();
  expect(view.queryByRole("link", { name: "People and safety" })).toBeNull();
});

test("attention items show three first and expand in place", async () => {
  const items = Array.from({ length: 8 }, (_, index) => ({
    id: `attention-${index}`,
    kind: "missing" as const,
    area: "search",
    title: `Attention item ${index + 1}`,
    line: "Needs a fix.",
    action: { label: "Open Repairs", href: "/settings/search" },
  }));
  const view = open("owner", { items, areas: {} });
  expect(await view.findByText("Attention item 1")).toBeTruthy();
  expect(view.getByText("Attention item 3")).toBeTruthy();
  expect(view.queryByText("Attention item 4")).toBeNull();
  const expand = view.getByRole("button", { name: "Show 5 more" });
  fireEvent.click(expand);
  expect(view.getByText("Attention item 8")).toBeTruthy();
  expect(view.getByRole("button", { name: "Show fewer" })).toBeTruthy();
});

test("audience filtering hides empty spec groups", async () => {
  const view = open("child");
  await waitFor(() => expect(view.getAllByRole("link", { name: "Account" }).length).toBeGreaterThan(0));
  expect(view.queryByRole("heading", { name: "Home" })).toBeNull();
  expect(view.queryByRole("heading", { name: "Maintenance" })).toBeNull();
  expect(view.queryByRole("link", { name: "System" })).toBeNull();
});


test("Settings home section headings use the All apps section title style", async () => {
  const view = open("owner", { items: [], areas: {} });
  const attention = await view.findByRole("heading", { name: "Needs attention · 0" });
  const group = await view.findByRole("heading", { name: "Home" });
  expect(attention.className).toBe("text-section font-semibold");
  expect(group.className).toBe("text-section font-semibold");
});

const backupCard = { id: "backup-offmachine", kind: "problem" as const, area: "backups", title: "Your newest backup that is not on this computer is 9 days old.", line: "Run a backup now so a recent copy is safe away from this computer.", action: { label: "Run a backup now", href: "/settings/system/storage" } };

test("the off-machine backup card shows the age and its button opens the backups page", async () => {
  localStorage.clear();
  const view = open("owner", { items: [backupCard], areas: {} });
  expect(await view.findByText("Your newest backup that is not on this computer is 9 days old.")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Run a backup now" }));
  await waitFor(() => expect(view.getByTestId("location").textContent).toBe("/settings/system/storage"));
});

test("Hide for a day removes the backup card and it stays hidden after a reload", async () => {
  localStorage.clear();
  const view = open("owner", { items: [backupCard], areas: {} });
  fireEvent.click(await view.findByRole("button", { name: "Hide for a day" }));
  await waitFor(() => expect(view.queryByText(backupCard.title)).toBeNull());
  expect(view.getByText("Needs attention · 0")).toBeTruthy();
  cleanup(); fixture?.restore(); fixture = null;
  const again = open("owner", { items: [backupCard], areas: {} });
  expect(await again.findByText("Everything is fine.")).toBeTruthy();
  expect(again.queryByText(backupCard.title)).toBeNull();
  localStorage.clear();
});

test("other attention rows have no Hide for a day button", async () => {
  localStorage.clear();
  const view = open("owner", { items: [{ ...backupCard, id: "search" }], areas: {} });
  await view.findByText(backupCard.title);
  expect(view.queryByRole("button", { name: "Hide for a day" })).toBeNull();
});

test("an empty {} attention reply renders the calm empty state", async () => {
  fixture = mockHome({ attention: {} as never });
  const view = renderWithQueryClient(<MemoryRouter initialEntries={["/settings"]}><Routes><Route path="settings" element={<SettingsHomePage person={makePerson("owner")} />} /></Routes></MemoryRouter>);
  expect(await view.findByText("Everything is fine.")).toBeTruthy();
});

test("the Settings home search finds a setting that lives inside a page", async () => {
  const view = open("owner");
  fireEvent.change(await view.findByRole("searchbox", { name: "Find a setting" }), { target: { value: "backup key saved" } });
  expect(await view.findByText("Backup key saved")).toBeTruthy();
  expect(view.queryByText("No settings match that search.")).toBeNull();
  expect(view.queryByRole("heading", { name: /Needs attention/ })).toBeNull();
});

test("the Settings home search never shows a child a household setting", async () => {
  const view = open("child");
  fireEvent.change(await view.findByRole("searchbox", { name: "Find a setting" }), { target: { value: "backup key saved" } });
  expect(await view.findByText("No settings match that search.")).toBeTruthy();
  expect(view.queryByText("Backup key saved")).toBeNull();
});

test("at phone width the attention list is in the menu column, above the menu", async () => {
  localStorage.clear();
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  try {
    const view = open("owner", { items: [backupCard], areas: {} });
    const card = await view.findByText(backupCard.title);
    const column = view.container.ownerDocument.querySelector("[data-slot=settings-column]")!;
    expect(column.contains(card)).toBe(true);
    const firstRow = column.querySelector("[data-slot=sidebar-menu-button]")!;
    expect(card.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  }
});
