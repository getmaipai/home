import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useSelfEditConfirm } from "./useSelfEditConfirm";
import { modeName } from "./codeWords";
import { Button } from "@maipai/ui/src/ui/button";

afterEach(cleanup);

function Picker({ applied }: { applied: string[] }) {
  const confirm = useSelfEditConfirm((mode) => applied.push(mode));
  return <>{confirm.dialog}<Button onClick={() => confirm.pick("full_access")}>pick</Button></>;
}

describe("useSelfEditConfirm: Full access", () => {
  test("waits for a yes, and names itself in the dialog and the header", async () => {
    const applied: string[] = [];
    const view = render(<Picker applied={applied} />);
    fireEvent.click(view.getByRole("button", { name: "pick" }));
    expect(await view.findByText("Allow full access?")).toBeTruthy();
    expect(applied).toEqual([]);
    fireEvent.click(view.getByRole("button", { name: "Allow" }));
    expect(applied).toEqual(["full_access"]);
    expect(modeName("full_access")).toBe("Full access");
  });
});
