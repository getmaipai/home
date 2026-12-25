import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Label } from "@maipai/ui/src/ui/label";
import { api } from "@/lib/api";
import { useCanGrantHouse } from "@/apps/reminders/HouseScenePicker";

// HOME-03: an adult names the lights and switches a task may turn on or off while they are away. The list and the refusal sentence come
// from the server (the same rule the task step applies when it runs); nothing here decides what counts. Default none; adults only.
export function HouseDevicePicker({ selected, onChange, hide = [] }: { selected: string[]; onChange: (next: string[]) => void; hide?: string[] }) {
  const allowed = useCanGrantHouse();
  const query = useQuery({ queryKey: ["house-task-devices"], queryFn: api.errandHouseDevices, enabled: allowed, retry: false });
  if (!allowed) return null;
  if (query.isError) return <p className="m-0 flex flex-wrap items-center gap-2 text-supporting text-muted-foreground">
    <span>{i18n._({ id: "I could not load your devices. Check your connection, then try again.", message: "I could not load your devices. Check your connection, then try again." })}</span>
    <Button variant="outline" onClick={() => void query.refetch()}>{i18n._({ id: "Try again", message: "Try again" })}</Button></p>;
  if (query.data?.status === "unreachable") return <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "I could not reach your home just now, so I cannot list its devices. Try again in a minute.", message: "I could not reach your home just now, so I cannot list its devices. Try again in a minute." })}</p>;
  if (query.data?.status === "not_configured") return <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "Connect your smart home to pick devices.", message: "Connect your smart home to pick devices." })}</p>;
  const devices = (Array.isArray(query.data?.devices) ? query.data.devices : []).filter((device) => !hide.includes(device.name));
  if (devices.length === 0) return null;
  return <fieldset className="m-0 grid gap-2 border-0 p-0">
    <legend className="p-0">{i18n._({ id: "Let this task turn these on or off while I'm away", message: "Let this task turn these on or off while I'm away" })}</legend>
    {devices.map((device) => <div key={device.name} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
      <Checkbox id={`house-device-${device.name}`} checked={selected.includes(device.name)} onCheckedChange={(value) => onChange(value === true ? [...selected, device.name] : selected.filter((item) => item !== device.name))} />
      <Label htmlFor={`house-device-${device.name}`}><span className="min-w-0 leading-snug">
        <span className="block break-words">{device.name}</span>
        <span className="block break-words text-supporting text-muted-foreground">{i18n._({ id: "in {room}", message: "in {room}", values: { room: device.room } })}</span>
      </span></Label>
    </div>)}
    {query.data?.refusal ? <p className="m-0 text-supporting text-muted-foreground">{query.data.refusal}</p> : null}
  </fieldset>;
}
