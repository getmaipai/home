import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { SpeechFlavorPicker } from "./SpeechFlavorPicker";

afterEach(cleanup);

describe("SpeechFlavorPicker example word", () => {
  test("the example word takes the chip's own text colour once the chip is selected, so it stays readable on the filled chip", () => {
    const view = render(<SpeechFlavorPicker value="warm" onChange={() => {}} />);
    const selected = view.container.querySelector('[data-state="on"]') as HTMLElement;
    const example = selected.querySelector("span") as HTMLElement;
    expect(example.className).toContain("text-muted-foreground");
    expect(example.className).toContain("[[data-state=on]_&]:text-inherit");
  });
});
