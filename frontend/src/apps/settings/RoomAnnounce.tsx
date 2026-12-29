import { i18n } from "@lingui/core";
import { useState } from "react";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { Switch } from "@maipai/ui/src/ui/switch";
import { Label } from "@maipai/ui/src/dashboard/components/ui/label";
import { Section } from "@maipai/ui/src/primitives/Section";
import { robotHasDance } from "@/apps/settings/RobotActions";
import { api, type DeviceInfo } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

/** The rooms with a robot that can read an announcement out, by the area saved on each robot. */
export function announceRooms(robots: DeviceInfo[]): Array<{ room: string; robots: DeviceInfo[] }> {
  const rooms = new Map<string, DeviceInfo[]>();
  for (const robot of robots) {
    const room = robot.area?.trim();
    if (!room || !robotHasDance(robot)) continue;
    rooms.set(room, [...(rooms.get(room) ?? []), robot]);
  }
  return [...rooms].map(([room, list]) => ({ room, robots: list })).sort((a, b) => a.room.localeCompare(b.room));
}

const answering = (robot: DeviceInfo): boolean => robot.state == null || robot.state.reachable;

/** ROOM-ANNOUNCE-01: pick a room on the Robots page and every robot there reads the words out. A screen only: chat cannot announce. */
export function RoomAnnounce({ robots }: { robots: DeviceInfo[] }) {
  const rooms = announceRooms(robots);
  const [picked, setPicked] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (rooms.length === 0) return null;
  const room = rooms.find((entry) => entry.room === picked) ?? rooms[0]!;
  const targets = room.robots.filter(answering);
  async function send(): Promise<void> {
    setBusy(true);
    setNote(null);
    setProblem(null);
    const results = await Promise.allSettled(targets.map((robot) => api.robotAnnounce(robot.id, text.trim(), urgent)));
    const sent = targets.filter((_, at) => results[at]!.status === "fulfilled").map((robot) => robot.name);
    const failed = targets.filter((_, at) => results[at]!.status === "rejected").map((robot) => robot.name);
    if (sent.length > 0) setNote(i18n._({ id: "Sent the announcement to {names}.", message: "Sent the announcement to {names}.", values: { names: sent.join(", ") } }));
    if (failed.length > 0) {
      const first = results.find((result): result is PromiseRejectedResult => result.status === "rejected")!;
      setProblem(errorLine(first.reason, i18n._({ id: "Could not send that to {name}. Check that it is switched on, then try again.", message: "Could not send that to {name}. Check that it is switched on, then try again.", values: { name: failed.join(", ") } })));
    } else setText("");
    setBusy(false);
  }
  return (
    <Section heading={i18n._({ id: "Announce to a room", message: "Announce to a room" })}>
      <form className="flex flex-col gap-3" data-testid="room-announce" onSubmit={(event) => { event.preventDefault(); if (!busy && targets.length > 0 && text.trim()) void send(); }}>
        <Label htmlFor="announce-room">{i18n._({ id: "Room", message: "Room" })}</Label>
        <Select value={room.room} onValueChange={(value) => { setPicked(value as string); setNote(null); setProblem(null); }}>
          <SelectTrigger id="announce-room"><SelectValue /></SelectTrigger>
          <SelectContent>{rooms.map((entry) => <SelectItem key={entry.room} value={entry.room}>{entry.room}</SelectItem>)}</SelectContent>
        </Select>
        <p className="text-body text-muted-foreground">{targets.length > 0
          ? i18n._({ id: "Read out by {names}.", message: "Read out by {names}.", values: { names: targets.map((robot) => robot.name).join(", ") } })
          : i18n._({ id: "No robot in this room is answering. Check that it is switched on.", message: "No robot in this room is answering. Check that it is switched on." })}</p>
        <Label htmlFor="announce-room-text">{i18n._({ id: "What to say", message: "What to say" })}</Label>
        <Input id="announce-room-text" value={text} maxLength={400} placeholder={i18n._({ id: "Dinner is ready", message: "Dinner is ready" })} onChange={(event) => setText(event.target.value)} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="announce-room-urgent">
            <Switch id="announce-room-urgent" checked={urgent} onCheckedChange={setUrgent} />
            {i18n._({ id: "Urgent", message: "Urgent" })}
          </Label>
          <Button type="submit" disabled={busy || targets.length === 0 || text.trim() === ""}>{busy ? i18n._({ id: "Sending…", message: "Sending…" }) : i18n._({ id: "Announce", message: "Announce" })}</Button>
        </div>
        {note ? <p className="text-body text-muted-foreground" role="status">{note}</p> : null}
        {problem ? <Alert variant="destructive"><AlertDescription>{problem}</AlertDescription></Alert> : null}
      </form>
    </Section>
  );
}
