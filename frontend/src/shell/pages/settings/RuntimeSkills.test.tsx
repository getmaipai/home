import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { api, type Roster } from "@/lib/api";
import { RuntimeSkillsSection } from "@/shell/pages/settings/RuntimeSkills";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";

// HOME-10: Settings > Skills > New skill, Try a phrase and the version list.
const methods = ["runtimeSkills", "runtimeSkill", "createRuntimeSkill", "saveRuntimeSkill", "deleteRuntimeSkill", "runtimeSkillVersions", "runtimeSkillVersion", "restoreRuntimeSkillVersion", "tryRuntimeSkill"] as const;
const originals = Object.fromEntries(methods.map((key) => [key, api[key]]));
const screen = new Proxy({}, { get: (_target, key) => (...args: unknown[]) => (within(document.body) as unknown as Record<string, (...a: unknown[]) => unknown>)[String(key)]!(...args) }) as ReturnType<typeof within>;
afterEach(() => { cleanup(); Object.assign(api, originals); });

const person = (role: string) => ({ id: "person-1", display_name: "Nova", role } as unknown as Roster);
const row = (over: Record<string, unknown> = {}) => ({ id: "rs-aaaa1111", name: "Bedtime story", when_to_use: "When asked for a bedtime story", scope: "personal" as "personal" | "household", child_allowed: false, can_edit: true, updated_at: "2026-12-01T10:00:00Z", updated_by: "Nova", correction: null as string | null, ...over });
const detail = (over: Record<string, unknown> = {}) => ({ ...row(), instructions: "Keep it calm.", ...over });
const rowAs = (over: Record<string, unknown>) => row(over) as ReturnType<typeof row>;
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); };

describe("RuntimeSkillsSection", () => {
  test("an empty {} reply shows the empty state and a New skill button, and nothing crashes", async () => {
    for (const key of methods) (api as Record<string, unknown>)[key] = async () => ({});
    const view = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    expect(await view.findByText("You have not written a skill yet")).toBeTruthy();
    expect(view.getByRole("button", { name: "New skill" })).toBeTruthy();
  });
  test("a child or a teen sees nothing here and no request is made", async () => {
    let asked = 0;
    api.runtimeSkills = async () => { asked += 1; return { skills: [], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } }; };
    for (const role of ["child", "teen", "guest"]) { const view = renderWithQueryClient(<RuntimeSkillsSection person={person(role)} />); expect(view.container.textContent).toBe(""); cleanup(); }
    expect(asked).toBe(0);
  });
  test("New skill: the form has the three fields with their limits and saves exactly what was typed", async () => {
    const saved: unknown[] = [];
    api.runtimeSkills = async () => ({ skills: [], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } });
    api.createRuntimeSkill = async (body) => { saved.push(body); return detail() as never; };
    const view = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await view.findByText("You have not written a skill yet");
    await press("New skill");
    const name = screen.getByLabelText("Name") as HTMLInputElement, when = screen.getByLabelText("When to use it") as HTMLInputElement, text = screen.getByLabelText("Instructions") as HTMLTextAreaElement;
    expect(name.maxLength).toBe(60); expect(when.maxLength).toBe(200); expect(text.maxLength).toBe(4000);
    expect((screen.getByRole("button", { name: "Save skill" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(name, { target: { value: "Bedtime story" } });
    fireEvent.change(when, { target: { value: "When asked for a bedtime story" } });
    fireEvent.change(text, { target: { value: "Keep it calm." } });
    expect(screen.getByText("13 of 4,000")).toBeTruthy();
    await press("Save skill");
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual({ name: "Bedtime story", when_to_use: "When asked for a bedtime story", instructions: "Keep it calm.", scope: "personal", child_allowed: false });
  });
  test("the pinned header holds only the title; the long explanation scrolls inside the body so a 375 px, 200% text phone keeps room", async () => {
    api.runtimeSkills = async () => ({ skills: [], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } });
    const view = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await view.findByText("You have not written a skill yet"); await press("New skill");
    const explanation = screen.getByText(/A skill is a set of instructions/);
    expect(explanation.closest("[data-slot=dialog-header]")).toBeNull();
    expect(explanation.closest("[data-slot=dialog-body]")).not.toBeNull();
  });
  test("the children's-chats switch row keeps end padding for the switch's larger tap area, so the dialog body has no sideways scroll", async () => {
    api.runtimeSkills = async () => ({ skills: [], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } });
    const view = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await view.findByText("You have not written a skill yet"); await press("New skill");
    const row = screen.getByRole("switch", { name: "Also allow it in children's chats" }).parentElement!;
    expect(row.className).toContain("pe-3");
  });
  test("only an owner or admin is offered Everyone at home", async () => {
    api.runtimeSkills = async () => ({ skills: [], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } });
    const adult = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await adult.findByText("You have not written a skill yet"); await press("New skill");
    expect(screen.queryByRole("radio", { name: "Everyone at home" })).toBeNull();
    cleanup();
    const owner = renderWithQueryClient(<RuntimeSkillsSection person={person("owner")} />);
    await owner.findByText("You have not written a skill yet"); await press("New skill");
    expect(screen.getByRole("radio", { name: "Everyone at home" })).toBeTruthy();
  });
  test("Try a phrase sends the draft as typed, shows the reply and whether the skill was used; an empty {} reply does not crash", async () => {
    const sent: unknown[] = [];
    api.runtimeSkills = async () => ({ skills: [], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } });
    const replies: unknown[] = [{ name: "Bedtime story", reply: { text: "Once upon a time." }, conversation_id: "c1", used_skill: true, remaining: 19 }, {}];
    api.tryRuntimeSkill = async (body) => { sent.push(body); return replies.shift() as never; };
    const view = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await view.findByText("You have not written a skill yet"); await press("New skill");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Bedtime story" } });
    fireEvent.change(screen.getByLabelText("When to use it"), { target: { value: "bedtime" } });
    fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Keep it calm." } });
    fireEvent.change(screen.getByLabelText("Phrase to try"), { target: { value: "tell me a story" } });
    await press("Try");
    expect(await screen.findByText("Once upon a time.")).toBeTruthy();
    expect(screen.getByText("Used the skill")).toBeTruthy();
    expect(sent[0]).toEqual({ name: "Bedtime story", when_to_use: "bedtime", instructions: "Keep it calm.", message: "tell me a story" });
    fireEvent.change(screen.getByLabelText("Phrase to try"), { target: { value: "again" } });
    await press("Try");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(screen.getByLabelText("Phrase to try")).toBeTruthy();
  });
  test("Edit shows the history: dated versions, a preview and Restore; an empty {} reply says there are none yet", async () => {
    const restored: string[] = [];
    api.runtimeSkills = async () => ({ skills: [row()], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } });
    api.runtimeSkill = async () => detail() as never;
    api.runtimeSkillVersions = async () => ({ versions: [{ id: "sv-1", saved_at: "2026-11-30T09:00:00Z", by_name: "Nova", name: "Old name" }], kept: 20 });
    api.runtimeSkillVersion = async () => ({ id: "sv-1", saved_at: "2026-11-30T09:00:00Z", by_name: "Nova", name: "Old name", fields: { name: "Old name", when_to_use: "old when", instructions: "Old instructions.", child_allowed: false } });
    api.restoreRuntimeSkillVersion = async (_id, versionId) => { restored.push(versionId); return detail() as never; };
    const view = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await view.findByText("Bedtime story");
    await press("Edit Bedtime story");
    expect(await screen.findByText("Old name")).toBeTruthy();
    await press("Preview version");
    expect(await screen.findByText("Old instructions.")).toBeTruthy();
    await press("Restore this version");
    await waitFor(() => expect(restored).toEqual(["sv-1"]));
    cleanup();
    api.runtimeSkillVersions = async () => ({}) as never;
    const again = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await again.findByText("Bedtime story");
    await press("Edit Bedtime story");
    expect(await screen.findByText(/No earlier versions yet/)).toBeTruthy();
  });
  test("two saves in the same minute read differently (seconds shown) in the history", async () => {
    api.runtimeSkills = async () => ({ skills: [row()], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } });
    api.runtimeSkill = async () => detail() as never;
    api.runtimeSkillVersions = async () => ({ versions: [
      { id: "sv-2", saved_at: "2026-12-25T10:01:45Z", by_name: "Sage", name: "Bedtime story" },
      { id: "sv-1", saved_at: "2026-12-25T10:01:12Z", by_name: "Sage", name: "Bedtime story" },
    ], kept: 20 });
    const view = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await view.findByText("Bedtime story");
    await press("Edit Bedtime story");
    await waitFor(() => expect(document.querySelectorAll("[data-slot=dialog-body] ul li").length).toBe(2));
    const lines = [...document.querySelectorAll("[data-slot=dialog-body] ul li p.font-medium")].map((p) => p.textContent ?? "");
    expect(lines[0]).not.toBe(lines[1]);
    for (const line of lines) expect(line).toMatch(/:\d\d:\d\d/);
  });
  test("the Edit skill dialog is capped at the window height, keeps title and buttons pinned and scrolls only its body", async () => {
    api.runtimeSkills = async () => ({ skills: [row()], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } });
    api.runtimeSkill = async () => detail() as never;
    api.runtimeSkillVersions = async () => ({ versions: [], kept: 20 });
    const view = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await view.findByText("Bedtime story");
    await press("Edit Bedtime story");
    const content = await waitFor(() => { const el = document.querySelector("[data-slot=dialog-content]"); expect(el).toBeTruthy(); return el!; });
    expect(content.className).toContain("max-h-[calc(100dvh-2rem)]");
    expect(content.className).toContain("overflow-hidden");
    expect(content.className.split(/\s+/)).not.toContain("overflow-y-auto");
    expect(content.querySelector(":scope > [data-slot=dialog-body]")).toBeTruthy();
    const box = screen.getByLabelText("Instructions") as HTMLTextAreaElement;
    expect(box.style.getPropertyValue("--textarea-min-rows")).toBe("8");
  });
  test("a correction from chat shows on the list and the skill, and Undo restores the text before it", async () => {
    const restored: string[] = [];
    api.runtimeSkills = async () => ({ skills: [rowAs({ correction: "Keep it shorter." })], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } });
    api.runtimeSkill = async () => detail({ correction: "Keep it shorter." }) as never;
    api.runtimeSkillVersions = async () => ({ versions: [{ id: "sv-1", saved_at: "2026-11-30T09:00:00Z", by_name: "Nova", name: "Bedtime story" }], kept: 20 });
    api.restoreRuntimeSkillVersion = async (_id, versionId) => { restored.push(versionId); return detail() as never; };
    const view = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await view.findByText("Changed from chat");
    await press("Edit Bedtime story");
    expect(await screen.findByText("Keep it shorter.")).toBeTruthy();
    await press("Undo this change");
    await waitFor(() => expect(restored).toEqual(["sv-1"]));
  });
  test("a household skill someone else wrote has no Edit button", async () => {
    api.runtimeSkills = async () => ({ skills: [rowAs({ scope: "household", can_edit: false })], limits: { name_max: 60, when_max: 200, instructions_max: 4000 } });
    const view = renderWithQueryClient(<RuntimeSkillsSection person={person("adult")} />);
    await view.findByText("Bedtime story");
    expect(view.getByText("Everyone at home")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit Bedtime story" })).toBeNull();
  });
});
