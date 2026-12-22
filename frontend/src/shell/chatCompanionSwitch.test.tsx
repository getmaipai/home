import { afterEach, describe, expect, test } from "bun:test";
import { setChatCompanionSwitch, useChatCompanionSwitch, type ChatCompanionSwitch } from "@/shell/chatCompanionSwitch";
import { cleanup, render } from "@testing-library/react";

afterEach(() => { cleanup(); setChatCompanionSwitch(null); });

describe("chat companion switch store", () => {
  test("equal values do not notify subscribers", () => {
    const onChange = async () => {};
    let renders = 0;
    function Reader() { useChatCompanionSwitch(); renders++; return null; }
    const view = render(<Reader />);
    const value = (choices: ChatCompanionSwitch["choices"]): ChatCompanionSwitch => ({ choices, activeId: "sage", onChange, notice: "", temporary: false });
    setChatCompanionSwitch(value([{ id: "sage", name: "Sage" }]));
    const initialRenders = renders;
    setChatCompanionSwitch(value([{ id: "sage", name: "Sage" }]));
    expect(renders).toBe(initialRenders);
    view.unmount();
  });
});
