// COMPANION-PROMPT-01: what a robot's companion prompt says about its body. The sentences come from the spec's clause table (vocab/bot-capabilities.json),
// keyed by the capability names the robot declared in its state frame. A robot that never reported gets no clause: unknown is not absent.
import { bodyClauses } from "@maipai/spec/body/ts/clauses.js";
import { reportedCapabilitiesOf } from "@/lib/devices";
import type { PrefixOptions } from "@/lib/turnShared";

/** The prefix options for a turn from this device: the bot place plus its body clauses. No device (web chat, a phone) means no body block. */
export function robotPrefixOptions(deviceId: string | undefined | null): PrefixOptions {
  if (!deviceId) return {};
  return { place: "bot", bodyClauses: bodyClauses(reportedCapabilitiesOf(deviceId)) };
}
