import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { api, type RobotStatus, type RobotStatusEntry } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { formatDate, formatTime } from "@/lib/format";

const REFRESH_MS = 30_000;
const SHOWN = 8;

/** "Low battery · 6.6 volts · 12%": what the robot last measured, in words. */
export function powerLine(power: RobotStatus["power"]): string {
  const state = power.low || power.state === "low" ? i18n._({ id: "Low battery", message: "Low battery" })
    : power.state === "battery" ? i18n._({ id: "On battery", message: "On battery" })
    : power.state === "plugged" ? i18n._({ id: "Plugged in", message: "Plugged in" })
    : null;
  const parts = [
    state,
    power.volts === null ? null : i18n._({ id: "{volts} volts", message: "{volts} volts", values: { volts: power.volts } }),
    power.battery_level === null ? null : i18n._({ id: "{level}%", message: "{level}%", values: { level: Math.round(power.battery_level * 100) } }),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : i18n._({ id: "No power reading", message: "No power reading" });
}

function when(stamp: string): string {
  return i18n._({ id: "{date} at {time}", message: "{date} at {time}", values: { date: formatDate(stamp), time: formatTime(stamp) } });
}

/** "On its dock · Lying on its side · Weak Wi-Fi": how the robot sits and how well it hears Home, from its pulse. Null when it sent none. */
export function positionLine(reading: Pick<RobotStatus, "posture" | "docked" | "signal">): string | null {
  const posture = reading.posture === "on_side" ? i18n._({ id: "Lying on its side", message: "Lying on its side" })
    : reading.posture === "tilted" ? i18n._({ id: "Tilted", message: "Tilted" })
    : reading.posture === "held" ? i18n._({ id: "Being held", message: "Being held" })
    : reading.posture === "falling" ? i18n._({ id: "Falling", message: "Falling" })
    : reading.posture === "upright" ? i18n._({ id: "Upright", message: "Upright" }) : null;
  const dock = reading.docked === true ? i18n._({ id: "On its dock", message: "On its dock" }) : reading.docked === false ? i18n._({ id: "Off its dock", message: "Off its dock" }) : null;
  const signal = reading.signal === "weak" ? i18n._({ id: "Weak Wi-Fi", message: "Weak Wi-Fi" })
    : reading.signal === "medium" ? i18n._({ id: "Fair Wi-Fi", message: "Fair Wi-Fi" })
    : reading.signal === "strong" ? i18n._({ id: "Strong Wi-Fi", message: "Strong Wi-Fi" }) : null;
  const parts = [dock, posture, signal].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Why it went offline, in two or three words, when its last pulse said. */
function offlineLabel(reason: string | null | undefined): string {
  if (reason === "critical_battery" || reason === "battery_flat") return i18n._({ id: "Went offline: battery ran flat", message: "Went offline: battery ran flat" });
  if (reason === "lost_wifi") return i18n._({ id: "Went offline: lost Wi-Fi", message: "Went offline: lost Wi-Fi" });
  if (reason === "shutting_down") return i18n._({ id: "Went offline: switched off", message: "Went offline: switched off" });
  if (reason === "updating") return i18n._({ id: "Went offline: installing an update", message: "Went offline: installing an update" });
  return i18n._({ id: "Went offline", message: "Went offline" });
}

/** What happened at this row, read against the row before it. */
function kindLabel(entry: RobotStatusEntry, before: RobotStatusEntry | undefined): string {
  if (entry.kind === "offline") return offlineLabel(entry.reason);
  if (entry.kind === "online") return i18n._({ id: "Came online", message: "Came online" });
  if (before && (entry.posture ?? null) !== (before.posture ?? null) && entry.posture) {
    if (entry.posture === "on_side") return i18n._({ id: "Tipped onto its side", message: "Tipped onto its side" });
    if (entry.posture === "falling") return i18n._({ id: "Fell", message: "Fell" });
    if (entry.posture === "held") return i18n._({ id: "Was picked up", message: "Was picked up" });
    if (entry.posture === "tilted") return i18n._({ id: "Was tilted", message: "Was tilted" });
    return i18n._({ id: "Back upright", message: "Back upright" });
  }
  if (before && typeof entry.docked === "boolean" && typeof before.docked === "boolean" && entry.docked !== before.docked) {
    return entry.docked ? i18n._({ id: "Went to its dock", message: "Went to its dock" }) : i18n._({ id: "Left its dock", message: "Left its dock" });
  }
  const low = (row: RobotStatusEntry) => row.power.low === true || row.power.state === "low";
  if (before && low(entry) && !low(before)) return i18n._({ id: "Battery got low", message: "Battery got low" });
  if (before && entry.power.state !== before.power.state && entry.power.state === "plugged") return i18n._({ id: "Plugged in", message: "Plugged in" });
  if (before && entry.power.state !== before.power.state && entry.power.state === "battery") return i18n._({ id: "Went on battery", message: "Went on battery" });
  if (before && entry.health.state !== before.health.state && (entry.health.state === "warn" || entry.health.state === "failed")) return i18n._({ id: "Health problem", message: "Health problem" });
  if (before && entry.activity !== before.activity && entry.activity === "asleep") return i18n._({ id: "Fell asleep", message: "Fell asleep" });
  if (before && entry.activity !== before.activity && before.activity === "asleep") return i18n._({ id: "Woke up", message: "Woke up" });
  if (before && entry.agent_version !== before.agent_version) return i18n._({ id: "Program updated", message: "Program updated" });
  if (before && entry.power.battery_level !== before.power.battery_level) return i18n._({ id: "Battery level changed", message: "Battery level changed" });
  return i18n._({ id: "Reading changed", message: "Reading changed" });
}

/** When the robot itself was last connected. A robot's program on a computer can keep checking in after the robot drops off,
 *  so a check-in newer than the drop is the program's, not the robot's. */
function robotLastSeen(status: { last_seen: string | null; offline_since?: string | null }): string {
  const seen = status.last_seen ?? "";
  return status.offline_since && Date.parse(seen) > Date.parse(status.offline_since) ? status.offline_since : seen;
}

/** ROBOT-HIST-01: when the robot was last seen, its last power reading, the likely reason it is offline and its recent
 * changes, from what Home stored. An admin view: it sits in the robot's detail view in Home settings, Devices. */
export function RobotStatusHistory({ deviceId }: { deviceId: string }) {
  const [status, setStatus] = useState<RobotStatus | null>(null);
  const [entries, setEntries] = useState<RobotStatusEntry[]>([]);
  const [keepDays, setKeepDays] = useState(30);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = () => Promise.all([api.robotStatus(deviceId), api.robotStatusHistory(deviceId)])
      .then(([now, history]) => { if (!live) return; setStatus(now); setEntries(history.entries); setKeepDays(history.keep_days); setError(null); })
      .catch((failure: unknown) => { if (live) setError(errorLine(failure, i18n._({ id: "Could not load this robot's status history. Check the connection and try again.", message: "Could not load this robot's status history. Check the connection and try again." }))); });
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => { live = false; clearInterval(timer); };
  }, [deviceId]);

  if (!status) return error ? <div data-testid="robot-status-history"><Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert></div> : null;
  // The five-minute samples say "still the same"; the list shows what changed, newest first.
  const real = entries.filter((entry) => entry.kind !== "sample");
  const changes = real.map((entry, index) => ({ entry, label: kindLabel(entry, real[index - 1]) })).slice(-SHOWN).reverse();
  return (
    <div data-testid="robot-status-history">
    <Section heading={i18n._({ id: "Status and history", message: "Status and history" })}>
      <div className="flex flex-col gap-4">
        {!status.online && status.reason_hint ? <Alert><AlertDescription>{status.reason_hint}</AlertDescription></Alert> : null}
        <ItemGroup variant="card" aria-label={i18n._({ id: "Robot status", message: "Robot status" })}>
          <Item size="setting">
            <ItemContent>
              <ItemTitle>{i18n._({ id: "Last seen", message: "Last seen" })}</ItemTitle>
              <ItemDescription>{status.last_seen === null ? i18n._({ id: "Never. This robot has not reported yet.", message: "Never. This robot has not reported yet." })
                : status.online ? i18n._({ id: "Reporting now", message: "Reporting now" }) : when(robotLastSeen(status))}</ItemDescription>
            </ItemContent>
            <Badge variant="secondary">{status.online ? i18n._({ id: "Online", message: "Online" }) : i18n._({ id: "Offline", message: "Offline" })}</Badge>
          </Item>
          <Item size="setting">
            <ItemContent>
              <ItemTitle>{status.online ? i18n._({ id: "Power", message: "Power" }) : i18n._({ id: "Last power reading", message: "Last power reading" })}</ItemTitle>
              <ItemDescription>{powerLine(status.power)}</ItemDescription>
            </ItemContent>
            {status.power.low || status.power.state === "low" ? <Badge variant="destructive">{i18n._({ id: "Low", message: "Low" })}</Badge> : null}
          </Item>
          {positionLine(status) ? <Item size="setting">
            <ItemContent>
              <ItemTitle>{status.online ? i18n._({ id: "Position and signal", message: "Position and signal" }) : i18n._({ id: "Last position and signal", message: "Last position and signal" })}</ItemTitle>
              <ItemDescription>{positionLine(status)}</ItemDescription>
            </ItemContent>
            {status.posture === "on_side" || status.posture === "falling" ? <Badge variant="destructive">{i18n._({ id: "Needs a hand", message: "Needs a hand" })}</Badge> : null}
          </Item> : null}
          <Item size="setting">
            <ItemContent>
              <ItemTitle>{i18n._({ id: "How long Home keeps this", message: "How long Home keeps this" })}</ItemTitle>
              <ItemDescription>{i18n._({ id: "Home keeps each robot's status for {days} days.", message: "Home keeps each robot's status for {days} days.", values: { days: keepDays } })}</ItemDescription>
            </ItemContent>
          </Item>
        </ItemGroup>
        {changes.length > 0 ? <ItemGroup variant="card" aria-label={i18n._({ id: "Recent changes", message: "Recent changes" })}>
          {changes.map(({ entry, label }) => (
            <Item size="setting" key={`${entry.at}:${entry.kind}`}>
              <ItemContent>
                <ItemTitle>{label}</ItemTitle>
                <ItemDescription>{[when(entry.at), powerLine(entry.power), entry.health.state === "warn" || entry.health.state === "failed" ? entry.health.note ?? i18n._({ id: "Health problem reported", message: "Health problem reported" }) : null].filter(Boolean).join(" · ")}</ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup> : null}
      </div>
    </Section>
    </div>
  );
}
