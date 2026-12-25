import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { Card } from "@maipai/ui/src/dashboard/components/ui/card";
import { RobotBody } from "@/apps/settings/RobotBody";
import type { DeviceInfo } from "@/lib/api";

afterEach(cleanup);

function robot(overrides: Partial<DeviceInfo> = {}): DeviceInfo {
  return { id: "robot-1", kind: "robot", name: "Riff", area: null, lastSeenAt: null, createdAt: "2026-09-01T00:00:00.000Z", capabilities: [], ...overrides };
}
function card(device: DeviceInfo, viewerRole: "owner" | "admin" | "adult" | "child" = "admin") {
  return render(<Card><RobotBody device={device} viewerRole={viewerRole} onSetMuted={async () => {}} onStartLiveView={async () => ({ view_id: "v", stream: "/s" })} onStopLiveView={async () => {}} onAnswerMotorReboot={async () => {}} /></Card>);
}

describe("robot card dashboard link", () => {
  test("an admin sees Open dashboard, opening a new tab safely, when the address is set", () => {
    const view = card(robot({ dashboard_url: "http://192.0.2.10:8650/" }));
    const link = view.getByRole("link", { name: "Open dashboard" });
    expect(link).toHaveAttribute("href", "http://192.0.2.10:8650/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(link.getAttribute("rel")).toContain("noreferrer");
  });
  test("no link when no address is set", () => {
    expect(card(robot()).queryByRole("link", { name: "Open dashboard" })).toBeNull();
  });
  test("no link for someone who is not an owner or admin", () => {
    expect(card(robot({ dashboard_url: "http://192.0.2.10:8650/" }), "adult").queryByRole("link", { name: "Open dashboard" })).toBeNull();
  });
  test("never links a javascript: address even if one reaches the page", () => {
    expect(card(robot({ dashboard_url: "javascript:alert(1)" })).queryByRole("link", { name: "Open dashboard" })).toBeNull();
  });
});
