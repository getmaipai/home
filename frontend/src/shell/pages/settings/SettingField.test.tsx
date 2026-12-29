import { expect, test, mock } from "bun:test";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import type { MergedSetting } from "@maipai/ui/src/settings/groupSettings";
import { SettingField } from "./SettingField";

test("renders does, state, and reason as kit descriptions without a wrapper", () => {
  const setting = {
    def: SettingsKey.parse({
      key: "test.description",
      scope: "person",
      selector: "boolean",
      default: false,
      label: "Example setting",
      level: "basic",
      lives_in: "person.test",
      honoured_by: ["home"],
    }),
    resolved: {
      key: "test.description",
      value: false,
      source: "default",
      label: "Example setting",
      level: "basic",
      secret: false,
      does: "Lets you choose this setting.",
      state: "Off",
      reason: "Turned off by your parents.",
    },
  } as MergedSetting;
  const { container } = render(<SettingField setting={setting} onChange={async () => true} onReset={() => {}} />);
  const descriptions = [...container.querySelectorAll('[data-slot="item-description"]')];
  expect(descriptions.map((description) => description.textContent)).toEqual([
    "Lets you choose this setting.",
    "Off",
    "Turned off by your parents.",
  ]);
  expect(descriptions).toHaveLength(3);
});

test("boolean setting rows use the large kit switch", () => {
  const def = SettingsKey.parse({ key: "test.large_switch", scope: "person", selector: "boolean", default: false, label: "Large switch", level: "basic", lives_in: "person.test", honoured_by: ["home"] });
  const view = render(<SettingField setting={{ def, resolved: { key: def.key, value: false, source: "default", label: def.label, level: "basic", secret: false } } as MergedSetting} onChange={async () => true} onReset={() => {}} />);
  expect(view.getByRole("switch", { name: "Large switch" }).getAttribute("data-size")).toBe("lg");
});

test("a select shows the plain-word option labels from the key's copy", () => {
  const setting = {
    def: SettingsKey.parse({
      key: "topics.bodies",
      scope: "person",
      selector: "select",
      range: { options: ["default", "redirect", "gentle"] },
      default: "default",
      label: "Bodies and relationships",
      level: "basic",
      lives_in: "person.topics",
      honoured_by: ["home"],
      copy: { does: "Sets how MaiPai talks about this.", option_labels: { default: "Follow child controls (recommended)", redirect: "Gently point to you", gentle: "Answer simply with correct body words" } },
    }),
    resolved: { key: "topics.bodies", value: "gentle", source: "user", label: "Bodies and relationships", level: "basic", secret: false },
  } as MergedSetting;
  const view = render(<SettingField setting={setting} onChange={async () => true} onReset={() => {}} />);
  expect(view.getByText("Answer simply with correct body words")).toBeTruthy();
  expect(view.queryByText("Gentle")).toBeNull();
});

test("dynamic model selects retain and explain the fixed off option", () => {
  const def = SettingsKey.parse({
    key: "engines.vision.choice", scope: "household", selector: "select",
    range: { options: ["off"], options_from: "models.vision" }, default: "auto",
    label: "Vision model choice", level: "basic", lives_in: "household.ai_models", honoured_by: ["home"],
    copy: { does: "Directs vision work.", options: { off: "Off: Home will not use photo understanding." } },
  });
  const view = render(<SettingField setting={{ def, resolved: { key: def.key, value: "auto", source: "default", label: def.label, level: "basic", secret: false } } as MergedSetting} onChange={async () => true} onReset={() => {}} />);
  fireEvent.click(view.getByRole("combobox", { name: "Vision model choice" }));
  expect(view.getByText("Off: Home will not use photo understanding.")).toBeTruthy();
});

test("turning companions off requires confirmation and cancel changes nothing", async () => {
  const onChange = mock(async () => true);
  const setting = {
    def: SettingsKey.parse({ key: "companions.allowed", scope: "person", selector: "boolean", layers: ["household", "person"], merge: "override", default: true, label: "AI companions", help: "They are on by default.", level: "basic", lives_in: "person.companions", honoured_by: ["home"] }),
    resolved: { key: "companions.allowed", value: true, source: "user", label: "AI companions", level: "basic", secret: false },
  } as MergedSetting;
  const view = render(<SettingField setting={setting} onChange={onChange} onReset={() => {}} />);
  fireEvent.click(view.getByRole("switch", { name: "AI companions" }));
  expect(await view.findByRole("alertdialog")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(onChange).not.toHaveBeenCalled());
  fireEvent.click(view.getByRole("switch", { name: "AI companions" }));
  fireEvent.click(await view.findByRole("button", { name: "Turn off" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(false));
});

test("a text setting whose default is empty can be saved blank", async () => {
  const def = SettingsKey.parse({ key: "test.blank_text", scope: "household", selector: "text", default: "", label: "Folder", level: "basic", lives_in: "household.test", honoured_by: ["home"] });
  const onChange = mock(async () => true);
  const view = render(<SettingField setting={{ def, resolved: { key: def.key, value: "/tmp/books", source: "user", label: def.label, level: "basic", secret: false } } as MergedSetting} onChange={onChange} onReset={() => {}} />);
  fireEvent.click(view.getByRole("button", { name: "Change" }));
  const input = view.getByRole("textbox", { name: "Folder" });
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(""));
});

test("talk preference uses a 600 character textarea and saves through the setting callback", async () => {
  const def = SettingsKey.parse({ key: "chat.talk_preferences", scope: "person", selector: "text", range: { max: 600 }, default: "", label: "How I like to be talked to", help: "Tell every companion how you like to be talked to. Only you see this.", level: "basic", lives_in: "person.memory", honoured_by: ["home"] });
  const onChange = mock(async () => true);
  const view = render(<SettingField setting={{ def, resolved: { key: def.key, value: "", source: "default", label: def.label, help: def.help, level: "basic", secret: false } } as MergedSetting} onChange={onChange} onReset={() => {}} />);
  fireEvent.click(view.getByRole("button", { name: "Change" }));
  const textarea = view.getByRole("textbox", { name: def.label }) as HTMLTextAreaElement;
  expect(textarea.maxLength).toBe(600);
  expect(view.getByText(def.help!)).toBeTruthy();
  fireEvent.change(textarea, { target: { value: "Please be warm and explain unfamiliar terms." } });
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith("Please be warm and explain unfamiliar terms."));
});

test("closing a value dialog discards its draft and failed saves keep it open", async () => {
  const def = SettingsKey.parse({ key: "test.dialog_text", scope: "person", selector: "text", default: "home", label: "Place name", level: "basic", lives_in: "person.test", honoured_by: ["home"] });
  const onChange = mock(async () => false);
  const view = render(<SettingField setting={{ def, resolved: { key: def.key, value: "home", source: "user", label: def.label, level: "basic", secret: false } } as MergedSetting} onChange={onChange} onReset={() => {}} />);
  fireEvent.click(view.getByRole("button", { name: "Change" }));
  const input = view.getByRole("textbox", { name: "Place name" });
  fireEvent.change(input, { target: { value: "new place" } });
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith("new place"));
  expect(view.getByRole("dialog")).toBeTruthy();
  expect((view.getByRole("textbox", { name: "Place name" }) as HTMLInputElement).value).toBe("new place");
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  fireEvent.click(view.getByRole("button", { name: "Change" }));
  expect((view.getByRole("textbox", { name: "Place name" }) as HTMLInputElement).value).toBe("home");
});

test("a guardian-held switch is shown read-only to the minor with who sets it, and an adult can still toggle it", async () => {
  const def = SettingsKey.parse({ key: "coding.person.terminal", scope: "person", selector: "boolean", default: false, label: "Terminal", level: "basic", lives_in: "person.coding", honoured_by: ["home"] });
  const resolved = { key: def.key, value: false, source: "default", label: "Terminal", level: "basic", secret: false };
  const onChange = mock(async () => true);
  const teen = render(<SettingField setting={{ def, resolved: { ...resolved, locked: true } } as MergedSetting} onChange={onChange} onReset={() => {}} />);
  const held = teen.getByRole("switch", { name: "Terminal" });
  expect(held.hasAttribute("disabled")).toBe(true);
  expect(teen.getByText("Set by a guardian")).toBeTruthy();
  fireEvent.click(held);
  expect(onChange).not.toHaveBeenCalled();
  teen.unmount();
  const adult = render(<SettingField setting={{ def, resolved } as MergedSetting} onChange={onChange} onReset={() => {}} />);
  expect(adult.queryByText("Set by a guardian")).toBeNull();
  fireEvent.click(adult.getByRole("switch", { name: "Terminal" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(true));
});

test("an owner or admin looking at a minor's switch can turn it on, and a stale ON reads off with its reason", async () => {
  const def = SettingsKey.parse({ key: "coding.person.terminal", scope: "person", selector: "boolean", default: false, label: "Terminal", level: "basic", lives_in: "person.coding", honoured_by: ["home"] });
  const onChange = mock(async () => true);
  const view = render(<SettingField setting={{ def, resolved: { key: def.key, value: false, source: "user", label: "Terminal", level: "basic", secret: false, reason: "Off until a guardian turns it on." } } as MergedSetting} onChange={onChange} onReset={() => {}} />);
  expect(view.getByText("Off until a guardian turns it on.")).toBeTruthy();
  expect(view.queryByText("Set by a guardian")).toBeNull();
  const toggle = view.getByRole("switch", { name: "Terminal" });
  expect(toggle.hasAttribute("disabled")).toBe(false);
  fireEvent.click(toggle);
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(true));
});

test("the teen brief switch is held the same way: read-only to the teen with Set by a guardian", async () => {
  const def = SettingsKey.parse({ key: "brief.teen.enabled", scope: "person", selector: "boolean", default: false, label: "Morning brief", level: "basic", lives_in: "person.notifications", honoured_by: ["home"] });
  const onChange = mock(async () => true);
  const view = render(<SettingField setting={{ def, resolved: { key: def.key, value: true, source: "user", label: "Morning brief", level: "basic", secret: false, locked: true } } as MergedSetting} onChange={onChange} onReset={() => {}} />);
  const toggle = view.getByRole("switch", { name: "Morning brief" });
  expect(toggle.hasAttribute("disabled")).toBe(true);
  expect(view.getByText("Set by a guardian")).toBeTruthy();
  fireEvent.click(toggle);
  expect(onChange).not.toHaveBeenCalled();
});

test("a byte cap shows and saves in GB", async () => {
  const def = SettingsKey.parse({ key: "test.cap_bytes", scope: "person", selector: "number", default: 0, label: "Cap", level: "basic", lives_in: "person.test", honoured_by: ["home"], display_scale: 1073741824 });
  const onChange = mock(async () => true);
  const view = render(<SettingField setting={{ def, resolved: { key: def.key, value: 2147483648, source: "user", label: def.label, level: "basic", secret: false } } as MergedSetting} onChange={onChange} onReset={() => {}} />);
  expect(view.getByText("2 GB")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Change" }));
  const input = view.baseElement.querySelector('input[type="number"]') as HTMLInputElement;
  expect(input.value).toBe("2");
  fireEvent.change(input, { target: { value: "3" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(3221225472));
});
