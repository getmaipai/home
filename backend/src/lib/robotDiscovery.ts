// ROBOT-DEVICE-01 (bot/docs/dev/design-reachy-mini-2026-09-27.md sections 9
// and 10): the Devices page's "Add a robot" flow finds a robot advertised
// on the LAN before an admin ever types anything. The daemon advertises
// itself as `_reachy-mini._tcp.local` with a TXT record naming its
// robot_name, model, version and hardware id (Pollen's own
// reachy_mini.utils.discovery, verified against bot's own running
// simulator on 2026-09-27: "mDNS service registered: reachy_mini on port
// 8000"). This mirrors lib/mdns.ts's own posture on the advertise side: a
// network that filters multicast, or any browser failure, is "found
// nothing" for the admin to retry, never a 500.
import { ROBOT_BODIES, type RobotBody } from "@maipai/spec/records/robot.js";
import { Bonjour } from "bonjour-service";

// bonjour-service's own `type` option omits the leading underscore and
// the `._tcp` suffix; it builds `_reachy-mini._tcp.local` from this same
// way lib/mdns.ts's own `type: "maipai"` becomes `_maipai._tcp.local`.

export interface DiscoveredRobot {
  /** The daemon's own robot_name (its advertised name, "reachy_mini" by default). */
  name: string;
  /** The mDNS hostname the daemon answers on (e.g. "reachy-mini.local"). */
  host: string;
  port: number;
  addresses: string[];
  model: string | null;
  daemonVersion: string | null;
  /** The unit's hardware id, when the daemon reports one (absent in simulation). */
  unitId: string | null;
}

function toDiscoveredRobot(service: {
  name: string;
  host: string;
  port: number;
  addresses?: string[];
  txt?: unknown;
}): DiscoveredRobot {
  const txt = (service.txt ?? {}) as Record<string, string>;
  return {
    name: txt.robot_name ?? service.name,
    host: service.host,
    port: service.port,
    addresses: service.addresses ?? [],
    model: txt.model ?? null,
    daemonVersion: txt.version ?? null,
    unitId: txt.unit_id ?? null,
  };
}

/**
 * Browses the LAN for every body's service (spec's body table) for `windowMs`, then returns
 * whatever answered. Best-effort: a network that filters multicast, or
 * any browser failure, returns an empty list, never throws.
 */
export interface RobotBrowserHost {
  find(opts: { type: string }): { on(event: "up", handler: (service: AdvertisedService) => void): unknown; stop(): void };
  destroy(): void;
}

export type AdvertisedService = Parameters<typeof toDiscoveredRobot>[0] & { fqdn: string };

/**
 * `deps.createHost` exists for tests: the gate proves the browse and TXT
 * reading against a fake host (tests/robotDiscovery.test.ts), and the real
 * multicast round trip lives in the bench lane
 * (tests/robotDiscovery.mdns.test.ts), never in the gate (GATE-FAST-01).
 */
export async function discoverRobots(windowMs = 2000, deps: { createHost?: () => RobotBrowserHost; bodies?: readonly Pick<RobotBody, "discovery">[] } = {}): Promise<DiscoveredRobot[]> {
  const found = new Map<string, DiscoveredRobot>();
  let bonjour: RobotBrowserHost | null = null;
  try {
    bonjour = deps.createHost ? deps.createHost() : new Bonjour();
    const browsers = (deps.bodies ?? ROBOT_BODIES).map((body) => {
      const browser = bonjour!.find({ type: body.discovery });
      browser.on("up", (service) => {
        found.set(service.fqdn, toDiscoveredRobot(service));
      });
      return browser;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, windowMs));
    for (const browser of browsers) browser.stop();
  } catch (err) {
    console.error(`[robot-discovery] failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    bonjour?.destroy();
  }
  return Array.from(found.values());
}
