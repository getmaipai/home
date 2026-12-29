import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { announceRooms, RoomAnnounce } from "@/apps/settings/RoomAnnounce";
import type { DeviceInfo } from "@/lib/api";

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

function robot(id: string, name: string, area: string | null, reachable = true): DeviceInfo {
  return { id, kind: "robot", name, area, lastSeenAt: null, createdAt: "2026-11-13T00:00:00.000Z", capabilities: ["light_ring", "head_pan_tilt"], state: { activity: "idle", muted: false, tracking: false, reachable, unreachableSince: null } } as DeviceInfo;
}

describe("ROOM-ANNOUNCE-01", () => {
  test("rooms come from the robots' areas; a robot with no area is left out", () => {
    expect(announceRooms([robot("a", "Rivet", "Kitchen"), robot("b", "Sprout", null), robot("c", "Nova", "Kitchen")]).map((r) => [r.room, r.robots.length])).toEqual([["Kitchen", 2]]);
    expect(render(<RoomAnnounce robots={[robot("b", "Sprout", null)]} />).queryByTestId("room-announce")).toBeNull();
  });

  test("Announce sends to every answering robot in the room and no other", async () => {
    const sent: string[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => { sent.push(`${String(url)} ${String(init?.body)}`); return Response.json({ id: "c1" }, { status: 202 }); }) as typeof fetch;
    const view = render(<RoomAnnounce robots={[robot("a", "Rivet", "Kitchen"), robot("b", "Sprout", "Kitchen", false), robot("c", "Nova", "Office")]} />);
    fireEvent.change(view.getByRole("textbox"), { target: { value: " Dinner is ready " } });
    fireEvent.click(view.getByRole("button", { name: "Announce" }));
    await view.findByText("Sent the announcement to Rivet.");
    expect(sent).toEqual(['/api/devices/a/commands {"kind":"announce","text":"Dinner is ready"}']);
  });
});
