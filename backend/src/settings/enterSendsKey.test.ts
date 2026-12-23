import { describe, expect, test } from "bun:test";
import { getRegistry } from "@/lib/settingsRegistry";

describe("ui.enter_sends declaration (CHAT-08)", () => {
  test("is a person select that defaults to following the device", () => {
    const entry = getRegistry().find((key) => key.key === "ui.enter_sends");
    expect(entry).toMatchObject({ scope: "person", selector: "select", default: "auto", level: "basic", lives_in: "person.chat", honoured_by: ["home"] });
    expect(entry?.range?.options).toEqual(["auto", "on", "off"]);
  });
});
