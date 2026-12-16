import { i18n } from "@lingui/core";
import { useState } from "react";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { api } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

/** ASSIST-NAME-01: the last setup screen, where the owner may name their assistant. Optional; leaving it empty keeps the companion's name. */
export function MeetAssistant() {
  const [name, setName] = useState("");
  const [state, setState] = useState<"idle" | "saved" | string>("idle");

  async function save() {
    const value = name.trim();
    if (value === "") return;
    try {
      const me = await api.me();
      await api.setSetting(`person:${me.id}`, "persona.assistant_name", value);
      setState("saved");
    } catch (cause) {
      setState(errorLine(cause, i18n._({ id: "Home could not save the name. You can set it later in your profile.", message: "Home could not save the name. You can set it later in your profile." })));
    }
  }

  return (
    <div className="flex flex-col gap-2 pt-3">
      <Label htmlFor="setup-assistant-name">{i18n._({ id: "Meet your assistant. What would you like to call it?", message: "Meet your assistant. What would you like to call it?" })}</Label>
      <Input id="setup-assistant-name" maxLength={40} value={name} placeholder={i18n._({ id: "Leave empty to keep its own name", message: "Leave empty to keep its own name" })} onChange={(event) => { setName(event.target.value); setState("idle"); }} onBlur={() => void save()} />
      {state === "idle" ? null : <p role="status" className="text-supporting text-muted-foreground">{state === "saved" ? i18n._({ id: "Saved", message: "Saved" }) : state}</p>}
    </div>
  );
}
