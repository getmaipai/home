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

/** What happened at this row, read against the row before it. */
function kindLabel(entry: RobotStatusEntry, before: RobotStatusEntry | undefined): string {
  if (entry.kind === "offline") return i18n._({ id: "Went offline", message: "Went offline" });
  if (entry.kind === "online") return i18n._({ id: "Came online", message: "Came online" });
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
                : status.online ? i18n._({ id: "Reporting now", message: "Reporting now" }) : when(status.last_seen)}</ItemDescription>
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
