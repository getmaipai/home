import { describe, expect, test, mock, afterEach, setSystemTime } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { AddRobotSection } from "@/apps/settings/AddRobotSection";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { DeviceInfo, DiscoveredRobotInfo } from "@/lib/api";

afterEach(() => {
  cleanup();
  setSystemTime(); // restore the real clock after any test that faked it
});

function robot(overrides: Partial<DiscoveredRobotInfo> = {}): DiscoveredRobotInfo {
  return {
    name: "reachy_mini",
    host: "reachy-mini.local",
    port: 8000,
    addresses: ["192.0.2.10"],
    model: "wireless",
    daemonVersion: "1.11.0",
    unitId: null,
    ...overrides,
  };
}

interface StubOptions {
  discovered?: DiscoveredRobotInfo[];
  /** null = 200 success; a string = the error message a 400/401 body carries. */
  approveResult?: null | { status: number; message: string };
  onApprove?: (body: { code: string; totpToken?: string }) => void;
}

function stubFetch(opts: StubOptions): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/api/devices/discover-robots")) {
      return Promise.resolve(new Response(JSON.stringify(opts.discovered ?? []), { status: 200 }));
    }
    if (url.endsWith("/api/auth/quick-connect/approve")) {
      const body = JSON.parse((init?.body as string) ?? "{}") as { code: string; totpToken?: string };
      opts.onApprove?.(body);
      if (opts.approveResult) {
        return Promise.resolve(new Response(JSON.stringify({ error: opts.approveResult.message }), { status: opts.approveResult.status }));
      }
      return Promise.resolve(new Response(JSON.stringify({ success: true, capabilities: ["camera", "light_ring"] }), { status: 200 }));
    }
    if (url.endsWith("/api/devices") || url.endsWith("/api/devices/robots")) {
      return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
    }
    throw new Error(`unstubbed fetch: ${url}`);
  }) as unknown as typeof fetch;
  return () => (globalThis.fetch = original);
}

function pairedDevice(overrides: Partial<DeviceInfo> = {}): DeviceInfo {
  return {
    id: "device-robot-1",
    kind: "robot",
    name: "Reachy Mini",
    area: null,
    lastSeenAt: null,
    createdAt: "2026-09-27T00:00:00.000Z",
    capabilities: [],
    ...overrides,
  };
}

function renderSection() {
  return renderWithQueryClient(<AddRobotSection />);
}

describe("AddRobotSection", () => {
  test("no robot found says so, not a blank list", async () => {
    const restore = stubFetch({ discovered: [] });
    try {
      const { findByText } = renderSection();
      await findByText("No robot found on your network yet.");
    } finally {
      restore();
    }
  });

  test("a discovered robot shows its name and model", async () => {
    const restore = stubFetch({ discovered: [robot({ name: "reachy_mini", model: "wireless" })] });
    try {
      const { findByText } = renderSection();
      await findByText("reachy_mini");
      await findByText(/wireless/);
    } finally {
      restore();
    }
  });

  test("a robot that reports no model is labeled Robot, never one brand", async () => {
    const restore = stubFetch({ discovered: [robot({ name: "unit-a", model: null })] });
    try {
      const { findByText, queryByText } = renderSection();
      await findByText("unit-a");
      await findByText(/^Robot · v/);
      expect(queryByText(/Reachy Mini/)).toBeNull();
    } finally {
      restore();
    }
  });

  test("a valid code pairs without needing a TOTP field", async () => {
    const calls: Array<{ code: string; totpToken?: string }> = [];
    const restore = stubFetch({ discovered: [], onApprove: (body) => calls.push(body) });
    try {
      const { findByPlaceholderText, findByRole, findByText, queryByPlaceholderText } = renderSection();
      fireEvent.change(await findByPlaceholderText("Six-digit code"), { target: { value: "ABC123" } });
      fireEvent.click(await findByRole("button", { name: "Pair" }));
      await findByText(/Approved/);
      expect(calls).toEqual([{ code: "ABC123", totpToken: undefined }]);
      expect(queryByPlaceholderText("Your current 2FA code")).toBeNull();
    } finally {
      restore();
    }
  });

  test("a TOTP-required response reveals the field, and a retry with it succeeds", async () => {
    // stubFetch's single-shot approveResult can't fail once then succeed on
    // a second call to the same route, so this test wires its own mock.
    const calls: Array<{ code: string; totpToken?: string }> = [];
    let first = true;
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/devices/discover-robots")) {
        return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
      }
      if (url.endsWith("/api/devices") || url.endsWith("/api/devices/robots")) {
        return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
      }
      if (url.endsWith("/api/auth/quick-connect/approve")) {
        const body = JSON.parse((init?.body as string) ?? "{}") as { code: string; totpToken?: string };
        calls.push(body);
        if (first) {
          first = false;
          return Promise.resolve(
            new Response(
              JSON.stringify({ error: "A current TOTP code is required to approve a new device" }),
              { status: 401 },
            ),
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
      }
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;

    try {
      const { findByPlaceholderText, findByRole, findByText } = renderSection();
      fireEvent.change(await findByPlaceholderText("Six-digit code"), { target: { value: "ABC123" } });
      fireEvent.click(await findByRole("button", { name: "Pair" }));

      const totpInput = await findByPlaceholderText("Your current 2FA code");
      fireEvent.change(totpInput, { target: { value: "654321" } });
      fireEvent.click(await findByRole("button", { name: "Pair" }));

      await findByText(/Approved/);
      await waitFor(() =>
        expect(calls).toEqual([
          { code: "ABC123", totpToken: undefined },
          { code: "ABC123", totpToken: "654321" },
        ]),
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  test("an unknown code shows the real error, not a generic one", async () => {
    const restore = stubFetch({ discovered: [], approveResult: { status: 400, message: "That code is no longer valid" } });
    try {
      const { findByPlaceholderText, findByRole, findByText } = renderSection();
      fireEvent.change(await findByPlaceholderText("Six-digit code"), { target: { value: "ZZZZZZ" } });
      fireEvent.click(await findByRole("button", { name: "Pair" }));
      await findByText("That code is no longer valid");
    } finally {
      restore();
    }
  });

  test("the add flow does not call itself done until the new robot's password is rotated", async () => {
    // ROBOT-DEVICE-01's own requirement: "the add flow refuses to finish
    // while the unit's published default SSH password stands." The device
    // row only exists once the robot's own poll creates it (not this
    // page's approve call), so the stub only starts returning it after
    // approve succeeds - proving the flow actually waits for that, not
    // just trusting the approve response.
    let approved = false;
    let rotated = false;
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/devices/discover-robots")) {
        return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
      }
      if (url.endsWith("/api/devices/robots")) {
        const robots = approved ? [pairedDevice()] : [];
        return Promise.resolve(new Response(JSON.stringify(robots), { status: 200 }));
      }
      if (url.endsWith("/api/auth/quick-connect/approve")) {
        approved = true;
        return Promise.resolve(new Response(JSON.stringify({ success: true, capabilities: [] }), { status: 200 }));
      }
      if (url.endsWith("/robot-password-status")) {
        return Promise.resolve(new Response(JSON.stringify({ rotated }), { status: 200 }));
      }
      if (url.endsWith("/rotate-robot-password")) {
        rotated = true;
        return Promise.resolve(new Response(JSON.stringify({ success: true, rotatedAt: "now", newPassword: "fresh-generated-pass" }), { status: 200 }));
      }
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;

    try {
      const { findByPlaceholderText, findByRole, findByText, queryByPlaceholderText, queryByText } = renderSection();
      fireEvent.change(await findByPlaceholderText("Six-digit code"), { target: { value: "ABC123" } });
      fireEvent.click(await findByRole("button", { name: "Pair" }));

      // The rotation form for the newly-paired device opens on its own -
      // no second click needed to reveal it, unlike the standing list.
      await findByText(/still has the vendor's published default password/);
      const hostInput = await findByPlaceholderText("Robot's LAN address");
      expect(queryByPlaceholderText("Six-digit code")).toBeNull();

      fireEvent.change(hostInput, { target: { value: "192.0.2.10" } });
      fireEvent.change(await findByPlaceholderText("Current password (leave blank to try the last one used)"), {
        target: { value: "vendor-default" },
      });
      fireEvent.click(await findByRole("button", { name: "Rotate" }));

      // The new password is shown once; the flow is not finished until "I saved it" is ticked.
      await findByText("fresh-generated-pass");
      expect(queryByText("Paired and its password is rotated - it's ready to use.")).toBeNull();
      expect((await findByRole("button", { name: "Done" })).hasAttribute("disabled")).toBe(true);
      fireEvent.click(await findByRole("checkbox", { name: "I saved it" }));
      fireEvent.click(await findByRole("button", { name: "Done" }));

      await findByText("Paired and its password is rotated - it's ready to use.");
      await findByPlaceholderText("Six-digit code"); // the form is back, ready for another robot
    } finally {
      globalThis.fetch = original;
    }
  });

  test("the add flow finishes without a password form for a no_vendor_login robot", async () => {
    let approved = false;
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/devices/discover-robots")) return Promise.resolve(new Response("[]", { status: 200 }));
      if (url.endsWith("/api/devices/robots")) return Promise.resolve(new Response(JSON.stringify(approved ? [pairedDevice({ capabilities: ["speaker", "eyes", "no_vendor_login"] })] : []), { status: 200 }));
      if (url.endsWith("/api/auth/quick-connect/approve")) {
        approved = true;
        return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
      }
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const { findByPlaceholderText, findByRole, findByText, queryByPlaceholderText } = renderSection();
      fireEvent.change(await findByPlaceholderText("Six-digit code"), { target: { value: "ABC123" } });
      fireEvent.click(await findByRole("button", { name: "Pair" }));
      await findByText(/No vendor password to change\./);
      expect(queryByPlaceholderText("Robot's LAN address")).toBeNull();
      fireEvent.click(await findByRole("button", { name: "Pair another robot" }));
      await findByPlaceholderText("Six-digit code");
    } finally {
      globalThis.fetch = original;
    }
  });

  test("a failed poll for the paired robot shows a retry, not a silent stall", async () => {
    // The pre-approve snapshot call and the post-approve poll hit the same
    // endpoint - only the poll (after approval) should fail here.
    let approved = false;
    let pollShouldFail = true;
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/devices/discover-robots")) {
        return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
      }
      if (url.endsWith("/api/devices/robots")) {
        if (!approved) return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
        if (pollShouldFail) return Promise.resolve(new Response("", { status: 500 }));
        return Promise.resolve(new Response(JSON.stringify([pairedDevice()]), { status: 200 }));
      }
      if (url.endsWith("/api/auth/quick-connect/approve")) {
        approved = true;
        return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
      }
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;

    try {
      const { findByPlaceholderText, findByRole, findByText } = renderSection();
      fireEvent.change(await findByPlaceholderText("Six-digit code"), { target: { value: "ABC123" } });
      fireEvent.click(await findByRole("button", { name: "Pair" }));

      const retryButton = await findByRole("button", { name: "Check again" });
      await findByText(/checking whether it finished pairing failed/);

      pollShouldFail = false;
      fireEvent.click(retryButton);

      await findByText(/still has the vendor's published default password/);
    } finally {
      globalThis.fetch = original;
    }
  });

  test("Start over abandons an in-progress wait and shows the pairing form again", async () => {
    // A code review (2026-09-27) found this flow had no way out when the
    // robot never claims the approval (an expired code, a reboot
    // mid-pairing, or - as today - nothing ever polling since RM-05
    // doesn't exist yet): /api/devices/robots keeps returning [], and
    // without this action the form stayed unmounted forever.
    const restore = stubFetch({ discovered: [] });
    try {
      const { findByPlaceholderText, findByRole, findByText, queryByPlaceholderText } = renderSection();
      fireEvent.change(await findByPlaceholderText("Six-digit code"), { target: { value: "ABC123" } });
      fireEvent.click(await findByRole("button", { name: "Pair" }));

      await findByText(/Waiting for the robot to finish pairing/);
      expect(queryByPlaceholderText("Six-digit code")).toBeNull();

      fireEvent.click(await findByRole("button", { name: "Start over" }));

      await findByPlaceholderText("Six-digit code");
    } finally {
      restore();
    }
  });

  test("the code is presumed expired once its TTL has passed, with its own Start over", async () => {
    // AddRobotSection's own once-a-second interval is what forces this
    // re-render: react-query's structural sharing keeps the same `data`
    // reference (and skips notifying the observer at all) across a poll
    // that keeps returning an equally-empty list, so nothing would
    // otherwise ever re-render to notice presumedExpired flip true no
    // matter how much real time passed - a live bug this test caught
    // before the ticking state was added.
    const restore = stubFetch({ discovered: [] });
    try {
      setSystemTime(new Date("2026-09-27T12:00:00.000Z"));
      const { findByPlaceholderText, findByRole, findByText } = renderSection();
      fireEvent.change(await findByPlaceholderText("Six-digit code"), { target: { value: "ABC123" } });
      fireEvent.click(await findByRole("button", { name: "Pair" }));
      await findByText(/Waiting for the robot to finish pairing/);

      setSystemTime(new Date("2026-09-27T12:06:00.000Z")); // 6 minutes later: past the 5-minute TTL

      await findByText(/code has likely expired/, {}, { timeout: 5000 });
      fireEvent.click(await findByRole("button", { name: "Start over" }));
      await findByPlaceholderText("Six-digit code");
    } finally {
      restore();
    }
  }, 10_000);
});
