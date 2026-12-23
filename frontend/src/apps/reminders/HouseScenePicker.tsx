import { i18n } from "@lingui/core";
import { useContext } from "react";
import { useQuery } from "@tanstack/react-query";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Label } from "@maipai/ui/src/ui/label";
import { request } from "@/lib/api";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";

// HOME-03: at hand-off an adult names the home scenes a task may run while they are away. Default none. Anyone who is not an adult
// (a child, a teen, a guest, a signed-out view) sees nothing and no scene list is fetched.
const ADULT_ROLES = ["owner", "admin", "adult"];
type Rooms = { rooms?: { entities?: { name: string; kind: string }[] }[] };

export function useCanGrantHouse(): boolean {
  const person = useContext(WakeWordPersonContext);
  return !!person && ADULT_ROLES.includes(person.role);
}

export function HouseScenePicker({ selected, onChange }: { selected: string[]; onChange: (next: string[]) => void }) {
  const allowed = useCanGrantHouse();
  const query = useQuery({ queryKey: ["house-rooms"], queryFn: () => request<Rooms>("/api/house/rooms"), enabled: allowed, retry: false });
  const rooms = Array.isArray(query.data?.rooms) ? query.data.rooms : [];
  const scenes = [...new Set(rooms.flatMap((room) => (Array.isArray(room.entities) ? room.entities : [])).filter((entity) => entity.kind === "scene").map((entity) => entity.name))];
  if (!allowed || scenes.length === 0) return null;
  return <fieldset className="m-0 grid gap-2 border-0 p-0">
    <legend className="p-0">{i18n._({ id: "Let this task run these scenes while I'm away", message: "Let this task run these scenes while I'm away" })}</legend>
    {scenes.map((name) => <div key={name} className="flex items-center gap-2">
      <Checkbox id={`house-scene-${name}`} checked={selected.includes(name)} onCheckedChange={(value) => onChange(value === true ? [...selected, name] : selected.filter((item) => item !== name))} />
      <Label htmlFor={`house-scene-${name}`}>{name}</Label>
    </div>)}
  </fieldset>;
}
