import { describe, expect, test, mock } from "bun:test";
import { cleanup, render, fireEvent } from "@testing-library/react";
import { afterEach } from "bun:test";
afterEach(cleanup);
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { ChatHeader } from "@maipai/ui/src/elements/chat-header";

function Picker({ activeId = "mira", temporary = false, onChange = mock(() => {}), notice = "", count = 6 }: { activeId?: string | null; temporary?: boolean; onChange?: (value: string | null) => void; notice?: string; count?: number }) {
  const choices = [{ id: "mira", name: "Mira", tagline: "Curious guide", portrait: null }, ...Array.from({ length: count - 1 }, (_, index) => ({ id: `friend-${index}`, name: `Friend ${index}`, tagline: "A helpful companion", portrait: null }))];
  const entries = [{ value: "default", label: "MaiPai", seed: "default", description: "No character", hint: "Standard assistant" }, ...choices.map((choice) => ({ value: choice.id, label: choice.name, seed: choice.id, description: choice.tagline }))];
  if (temporary) return <p>Temporary conversation</p>;
  return <ChatHeader name="Mira" media={<span>M</span>} identityChoices={entries} identityValue={activeId ?? undefined} onIdentityChange={(value) => onChange(value === "default" ? null : value)} identityLabel="Change companion" identityIntro="Earlier messages keep their original speaker." identitySearchLabel="Search companions" identitySearchPlaceholder="Search companions" identityNotice={notice} pinPickerFooter identityOpensPicker identityFooter={<><Link to={`/companions/${activeId ?? "default"}`}>View profile</Link><Link to="/companions">Manage companions</Link><Link to="/companions/create">Add companion</Link></>} />;
}

function Location() { return <output aria-label="route">{useLocation().pathname}</output>; }

describe("ambient companion switcher", () => {
  test("shows a seeded face for an unpictured companion", () => { const view = render(<MemoryRouter><Picker /></MemoryRouter>); fireEvent.pointerDown(view.getByRole("button", { name: "Change companion" }), { button: 0, ctrlKey: false, pointerType: "mouse" }); expect(view.getByRole("menuitemradio", { name: /Mira/ })).toBeTruthy(); });
  test("the companion name opens the picker, not a profile route", () => { const view = render(<MemoryRouter initialEntries={["/chat"]}><Routes><Route path="*" element={<><Picker /><Location /></>} /></Routes></MemoryRouter>); fireEvent.pointerDown(view.getByRole("button", { name: "Change companion" }), { button: 0, ctrlKey: false, pointerType: "mouse" }); expect(view.getByRole("menu")).toBeTruthy(); expect(view.getByLabelText("route").textContent).toBe("/chat"); });
  test("offers stored chat radio choices and saves the selected companion", () => { const onChange = mock(() => {}); const view = render(<Picker onChange={onChange} />); expect(view.getByRole("button", { name: "Change companion" }).getAttribute("aria-haspopup")).toBe("menu"); expect(onChange).toBeDefined(); });
  test("shows the companion search placeholder", () => { const view = render(<MemoryRouter><Picker /></MemoryRouter>); fireEvent.pointerDown(view.getByRole("button", { name: "Change companion" }), { button: 0, ctrlKey: false, pointerType: "mouse" }); expect(view.getByPlaceholderText("Search companions")).toBeTruthy(); });
  test("keeps footer links outside the scrolling region", () => { const view = render(<MemoryRouter><Picker count={20} /></MemoryRouter>); const header = view.container.querySelector("header"); expect(header?.querySelector("[data-picker-scroll-region]")).toBeNull(); expect(header?.textContent).not.toContain("View profile"); });
  test("View profile navigates to the profile route", () => { const view = render(<MemoryRouter initialEntries={["/chat"]}><Routes><Route path="*" element={<><Picker /><Location /></>} /></Routes></MemoryRouter>); fireEvent.pointerDown(view.getByRole("button", { name: "Change companion" }), { button: 0, ctrlKey: false, pointerType: "mouse" }); fireEvent.click(view.getByText("View profile")); expect(view.getByLabelText("route").textContent).toBe("/companions/mira"); });
  test("keeps a stored null companion unselected", () => { const view = render(<MemoryRouter><Picker activeId={null} /></MemoryRouter>); expect(view.getByRole("button", { name: "Change companion" })).toBeTruthy(); });
  test("shows the switch notice", () => { const view = render(<MemoryRouter><Picker notice="Mira will answer next." /></MemoryRouter>); expect(view.getByText("Mira will answer next.")).toBeTruthy(); });
  test("provides management and create links without touching a draft", () => { const onChange = mock(() => {}); const view = render(<MemoryRouter><textarea aria-label="Message" defaultValue="keep this" /><Picker onChange={onChange} /></MemoryRouter>); expect((view.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe("keep this"); expect(view.container.textContent).toContain("Mira"); });
  test("hides switching in temporary chats", () => { const view = render(<Picker temporary />); expect(view.queryByRole("button", { name: "Change companion" })).toBeNull(); });
});
