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
import { canControl, fromRoom, givenCount, levelOf, roomCanBeChosen, withLevel, type Level } from "@/apps/settings/robotHouseLists";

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
  const labels: Record<Level, string> = { none: i18n._({ id: "Not allowed", message: "Not allowed" }), see: i18n._({ id: "Can see", message: "Can see" }), control: i18n._({ id: "Can see and change", message: "Can see and change" }) };
  const pick = (entry: string, value: Level, options: readonly Level[], label: string) => (
    <Select disabled={save.busy} value={value} onValueChange={(next) => { void save.run(withLevel(see, control, entry, next as Level)); }}>
      <SelectTrigger aria-label={label}><SelectValue>{labels[value]}</SelectValue></SelectTrigger>
      <SelectContent>{options.map((level) => <SelectItem key={level} value={level}>{labels[level]}</SelectItem>)}</SelectContent>
    </Select>
  );
  const rooms = registry.data?.rooms ?? [];
  return <Section heading={i18n._({ id: "Smart home", message: "Smart home" })}>
    <div className="flex flex-col gap-3">
      <p>{i18n._({ id: "Choose what {name} may use in the house. Anyone who talks to {name} can use what you choose here, so pick only what you would let a guest use.", message: "Choose what {name} may use in the house. Anyone who talks to {name} can use what you choose here, so pick only what you would let a guest use.", values: { name } })}</p>
      {registry.isError || values.isError ? <p role="alert">{i18n._({ id: "Could not load your rooms and devices. Check the Home Assistant connection in Settings, House, then open this page again.", message: "Could not load your rooms and devices. Check the Home Assistant connection in Settings, House, then open this page again." })}</p> : null}
      {registry.data && rooms.length === 0 ? <p role="status">{i18n._({ id: "No rooms or devices yet. Connect Home Assistant in Settings, House, then come back.", message: "No rooms or devices yet. Connect Home Assistant in Settings, House, then come back." })}</p> : null}
      {values.data && rooms.length > 0 ? <p role="status">{givenCount(see, control) === 0 ? i18n._({ id: "{name} cannot use anything in the house yet.", message: "{name} cannot use anything in the house yet.", values: { name } }) : i18n._({ id: "{count, plural, one {# room or device chosen} other {# rooms and devices chosen}}", message: "{count, plural, one {# room or device chosen} other {# rooms and devices chosen}}", values: { count: givenCount(see, control) } })}</p> : null}
      {values.data ? rooms.map((room) => <Collapsible key={room.id}>
        <CollapsibleTrigger render={<Button type="button" variant="outline" />}>{room.name}</CollapsibleTrigger>
        <CollapsibleContent><Table><TableBody>
          {roomCanBeChosen(room) ? <TableRow><TableCell>{i18n._({ id: "Everything ordinary in {room}", message: "Everything ordinary in {room}", values: { room: room.name } })}</TableCell><TableCell>{pick(`area:${room.id}`, levelOf(see, control, `area:${room.id}`), ["none", "see", "control"], room.name)}</TableCell></TableRow> : null}
          {room.entities.map((item) => {
            const own = levelOf(see, control, `entity:${item.id}`); const given = fromRoom(see, control, room, item);
            const shown: Level = own === "control" || given === "control" ? "control" : own === "see" || given === "see" ? "see" : "none";
            const options: Level[] = canControl(item) ? (given === "control" ? ["control"] : given === "see" ? ["see", "control"] : ["none", "see", "control"]) : ["none", "see"];
            return <TableRow key={item.id}><TableCell>{item.name}{item.sensitive && item.sensitive !== "camera" ? <> · {i18n._({ id: "asks first", message: "asks first" })}</> : null}</TableCell><TableCell>{pick(`entity:${item.id}`, shown, options, item.name)}</TableCell></TableRow>;
          })}
        </TableBody></Table></CollapsibleContent>
      </Collapsible>) : null}
      <p>{i18n._({ id: "A lock, garage door or alarm is never included with its room: choose it by name. The robot asks before it locks or closes one. Unlocking needs the switch and code below.", message: "A lock, garage door or alarm is never included with its room: choose it by name. The robot asks before it locks or closes one. Unlocking needs the switch and code below." })}</p>
      <SettingsRenderer scope="device" scopeValue={scope} includeKeys={["device.house.unlock_by_voice", "device.house.unlock_code"]} plainRows />
    </div>
  </Section>;
}
