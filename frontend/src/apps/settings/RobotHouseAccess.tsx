// SHB-09: what a robot may use in the house, picked from the home's own rooms, devices and cameras (Home Assistant and Frigate).
// It writes the robot's two lists (device.house.see, device.house.control); anyone who talks to the robot can use what is chosen.
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useHubMutation } from "@/lib/useHubMutation";
import { SettingsRenderer } from "@/shell/pages/settings/SettingsRenderer";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Button } from "@maipai/ui/src/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@maipai/ui/src/dashboard/components/ui/collapsible";
import { Table, TableBody, TableCell, TableRow } from "@maipai/ui/src/dashboard/components/ui/table";
import { allLevel, canControl, fromRoom, givenCount, roomLevel, roomSeeOnly, shownLevel, withAllLevel, withLevel, withRoomLevel, type Level } from "@/apps/settings/robotHouseLists";

const SEE = "device.house.see"; const CONTROL = "device.house.control";

export function RobotHouseAccess({ deviceId, name }: { deviceId: string; name: string }) {
  const scope = `device:${deviceId}`;
  const queryClient = useQueryClient();
  const registry = useQuery({ queryKey: ["house-admin-registry"], queryFn: api.houseAdminRegistry });
  const values = useQuery({ queryKey: ["robot-house-lists", deviceId], queryFn: () => api.settingsValues(scope) });
  const see = values.data?.find((row) => row.key === SEE)?.value ?? "";
  const control = values.data?.find((row) => row.key === CONTROL)?.value ?? "";
  const save = useHubMutation({
    verb: "save what this robot may use",
    mutationFn: async (next: { see: string; control: string }) => { if (next.see !== see) await api.setSetting(scope, SEE, next.see); if (next.control !== control) await api.setSetting(scope, CONTROL, next.control); return true; },
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ["robot-house-lists", deviceId] }); },
  });
  const labels: Record<Level | "mixed", string> = { none: i18n._({ id: "Cannot use", message: "Cannot use" }), see: i18n._({ id: "Can see", message: "Can see" }), control: i18n._({ id: "Can see and change", message: "Can see and change" }), mixed: i18n._({ id: "Some", message: "Some" }) };
  const pick = (value: Level | "mixed", options: readonly Level[], label: string, onPick: (next: Level) => { see: string; control: string }) => (
    <Select disabled={save.busy} value={value} onValueChange={(next) => { void save.run(onPick(next as Level)); }}>
      <SelectTrigger aria-label={label}><SelectValue>{labels[value]}</SelectValue></SelectTrigger>
      <SelectContent>{options.map((level) => <SelectItem key={level} value={level}>{labels[level]}</SelectItem>)}</SelectContent>
    </Select>
  );
  const rooms = registry.data?.rooms ?? [];
  const ALL: Level[] = ["none", "see", "control"];
  return <Section heading={i18n._({ id: "Smart home", message: "Smart home" })}>
    <div className="flex flex-col gap-3">
      <p>{i18n._({ id: "Choose what {name} may use in the house. Anyone who talks to {name} can use what you choose here, so pick only what you would let a guest use.", message: "Choose what {name} may use in the house. Anyone who talks to {name} can use what you choose here, so pick only what you would let a guest use.", values: { name } })}</p>
      {registry.isError || values.isError ? <p role="alert">{i18n._({ id: "Could not load your rooms and devices. Check the Home Assistant connection in Settings, Connections, Home Assistant, then open this page again.", message: "Could not load your rooms and devices. Check the Home Assistant connection in Settings, Connections, Home Assistant, then open this page again." })}</p> : null}
      {registry.data && rooms.length === 0 ? <p role="status">{i18n._({ id: "No rooms or devices yet. Connect Home Assistant in Settings, Connections, Home Assistant, then come back.", message: "No rooms or devices yet. Connect Home Assistant in Settings, Connections, Home Assistant, then come back." })}</p> : null}
      {values.data && rooms.length > 0 ? <p role="status">{givenCount(see, control) === 0 ? i18n._({ id: "{name} cannot use anything in the house yet.", message: "{name} cannot use anything in the house yet.", values: { name } }) : i18n._({ id: "{count, plural, one {# room or device chosen} other {# rooms and devices chosen}}", message: "{count, plural, one {# room or device chosen} other {# rooms and devices chosen}}", values: { count: givenCount(see, control) } })}</p> : null}
      {values.data && rooms.length > 0 ? <div className="flex items-center justify-between gap-3"><strong>{i18n._({ id: "The whole house", message: "The whole house" })}</strong>{pick(allLevel(see, control, rooms), ALL, i18n._({ id: "The whole house", message: "The whole house" }), (next) => withAllLevel(see, control, rooms, next))}</div> : null}
      {values.data ? rooms.map((room) => <Collapsible key={room.id}>
        <div className="flex items-center justify-between gap-3">
          <CollapsibleTrigger render={<Button type="button" variant="outline" />}>{room.name} · {room.entities.length}</CollapsibleTrigger>
          {pick(roomLevel(see, control, room), roomSeeOnly(room) ? ["none", "see"] : ALL, room.name, (next) => withRoomLevel(see, control, room, next))}
        </div>
        <CollapsibleContent><Table><TableBody>
          {room.entities.map((item) => {
            const given = fromRoom(see, control, room, item);
            const options: Level[] = canControl(item) ? (given === "control" ? ["control"] : given === "see" ? ["see", "control"] : ALL) : ["none", "see"];
            return <TableRow key={item.id}><TableCell><div>{item.name}{item.sensitive && item.sensitive !== "camera" ? <> · {i18n._({ id: "asks first", message: "asks first" })}</> : null}</div><div className="text-body text-muted-foreground">{item.id}</div></TableCell><TableCell>{pick(shownLevel(see, control, room, item), options, `${item.name} (${item.id})`, (next) => withLevel(see, control, `entity:${item.id}`, next))}</TableCell></TableRow>;
          })}
        </TableBody></Table></CollapsibleContent>
      </Collapsible>) : null}
      <p>{i18n._({ id: "A choice for a room or the whole house covers its ordinary devices and lets its cameras be seen. A lock, garage door or alarm is never included: choose it by name. The robot asks before it locks or closes one. Unlocking needs the switch and code below.", message: "A choice for a room or the whole house covers its ordinary devices and lets its cameras be seen. A lock, garage door or alarm is never included: choose it by name. The robot asks before it locks or closes one. Unlocking needs the switch and code below." })}</p>
      <SettingsRenderer scope="device" scopeValue={scope} includeKeys={["device.house.unlock_by_voice", "device.house.unlock_code"]} plainRows />
    </div>
  </Section>;
}
