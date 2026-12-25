import { describe, expect, test, mock, afterEach } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { robotPasswordShownDialog, ShowRobotPassword } from "@/apps/settings/RobotPasswordShown";

afterEach(cleanup);

describe("robotPasswordShownDialog", () => {
  test("shows the password with a warning, and will not close until 'I saved it' is ticked", async () => {
    const onClose = mock(() => {});
    const { getByText, getByRole } = render(<>{robotPasswordShownDialog("pw-123", onClose)}</>);
    getByText("pw-123");
    getByText(/will not show this again/);
    const done = getByRole("button", { name: "Done" });
    expect(done.hasAttribute("disabled")).toBe(true);
    fireEvent.click(done);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(getByRole("checkbox", { name: "I saved it" }));
    fireEvent.click(getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("ShowRobotPassword", () => {
  test("asks for the passcode, shows the password once, and forgets it on close", async () => {
    const original = globalThis.fetch;
    const bodies: string[] = [];
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/reveal-robot-password")) {
        bodies.push(String(init?.body));
        return Promise.resolve(new Response(JSON.stringify({ sshUsername: "pollen", password: "saved-pw-9", rotatedAt: "now" }), { status: 200 }));
      }
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const { getByRole, findByText, getByLabelText, queryByText } = render(<ShowRobotPassword deviceId="device-1" />);
      expect(queryByText("saved-pw-9")).toBeNull();
      fireEvent.click(getByRole("button", { name: "Show saved robot password" }));
      fireEvent.change(getByLabelText("Your PIN or password"), { target: { value: "my-pass" } });
      fireEvent.click(getByRole("button", { name: "Show password" }));
      await findByText("saved-pw-9");
      expect(JSON.parse(bodies[0]!)).toEqual({ secret: "my-pass" });
      fireEvent.click(getByRole("checkbox", { name: "I saved it" }));
      fireEvent.click(getByRole("button", { name: "Done" }));
      await waitFor(() => expect(queryByText("saved-pw-9")).toBeNull());
    } finally {
      globalThis.fetch = original;
    }
  });

  test("a wrong passcode shows the problem and no password", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock(() => Promise.resolve(new Response(JSON.stringify({ error: "Invalid PIN or password" }), { status: 401 }))) as unknown as typeof fetch;
    try {
      const { getByRole, getByLabelText, findByText, queryByTestId } = render(<ShowRobotPassword deviceId="device-1" />);
      fireEvent.click(getByRole("button", { name: "Show saved robot password" }));
      fireEvent.change(getByLabelText("Your PIN or password"), { target: { value: "nope" } });
      fireEvent.click(getByRole("button", { name: "Show password" }));
      await findByText(/Invalid PIN or password|Could not show/);
      expect(queryByTestId("robot-password")).toBeNull();
    } finally {
      globalThis.fetch = original;
    }
  });
});
