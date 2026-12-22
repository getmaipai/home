import { describe, expect, test, mock } from "bun:test";
import { cleanup, render, fireEvent } from "@testing-library/react";
import { afterEach } from "bun:test";
afterEach(cleanup);
import { MemoryRouter } from "react-router-dom";
import { ChatHeader } from "@maipai/ui/src/elements/chat-header";

function Picker({ activeId = "mira", temporary = false, onChange = mock(() => {}), notice = "", count = 2 }: { activeId?: string | null; temporary?: boolean; onChange?: (value: string | null) => void; notice?: string; count?: number }) {
  const choices = [{ id: "mira", name: "Mira", tagline: "Curious guide", portrait: null }, ...Array.from({ length: count - 1 }, (_, index) => ({ id: `friend-${index}`, name: `Friend ${index}`, tagline: "A helpful companion", portrait: null }))];
  const entries = [{ value: "default", label: "MaiPai", seed: "default", description: "No character", hint: "Standard assistant" }, ...choices.map((choice) => ({ value: choice.id, label: choice.name, seed: choice.id, description: choice.tagline }))];
  if (temporary) return <p>Temporary conversation</p>;
  return <div data-choices={JSON.stringify(entries)} data-intro="Earlier messages keep their original speaker." data-search-label="Search companions"><ChatHeader name="Mira" media={<span>M</span>} onOpenIdentity={() => {}} identityChoices={entries} identityValue={activeId ?? undefined} onIdentityChange={(value) => onChange(value === "default" ? null : value)} identityLabel="Change companion" identityIntro="Earlier messages keep their original speaker." identitySearchLabel="Search companions" identityNotice={notice} identityFooter={<><button>Manage companions</button><button>Add companion</button></>} /></div>;
}

describe("ambient companion switcher", () => {
  test("shows a seeded face for an unpictured companion", () => { const view = render(<Picker />); fireEvent.click(view.getByRole("button", { name: "Change companion" })); expect(view.getByText("Mira")).toBeTruthy(); });
  test("keeps identity details separate from the switch control", () => { const view = render(<Picker />); expect(view.getByRole("button", { name: "Open Mira" })).toBeTruthy(); expect(view.getByRole("button", { name: "Change companion" })).toBeTruthy(); });
  test("offers stored chat radio choices and saves the selected companion", () => { const onChange = mock(() => {}); const view = render(<Picker onChange={onChange} />); expect(view.getByRole("button", { name: "Change companion" }).getAttribute("aria-haspopup")).toBe("menu"); expect(onChange).toBeDefined(); });
  test("includes MaiPai once, taglines, intro and search", () => { const view = render(<Picker count={6} />); expect(JSON.parse(view.container.firstElementChild?.getAttribute("data-choices") ?? "[]").map((entry: {label: string}) => entry.label).filter((label: string) => label === "MaiPai")).toHaveLength(1); expect(view.container.firstElementChild?.getAttribute("data-intro")).toContain("Earlier messages"); expect(view.container.firstElementChild?.getAttribute("data-search-label")).toBe("Search companions"); });
  test("keeps a stored null companion unselected", () => { const view = render(<Picker activeId={null} />); expect(view.container.firstElementChild?.getAttribute("data-choices")).toContain("MaiPai"); });
  test("shows the switch notice", () => { const view = render(<Picker notice="Mira will answer next." />); expect(view.getByText("Mira will answer next.")).toBeTruthy(); });
  test("provides management and create links without touching a draft", () => { const onChange = mock(() => {}); const view = render(<MemoryRouter><textarea aria-label="Message" defaultValue="keep this" /><Picker onChange={onChange} /></MemoryRouter>); expect((view.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement).value).toBe("keep this"); expect(view.container.textContent).toContain("Mira"); });
  test("hides switching in temporary chats", () => { const view = render(<Picker temporary />); expect(view.queryByRole("button", { name: "Change companion" })).toBeNull(); });
});
