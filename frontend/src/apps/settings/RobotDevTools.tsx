import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Switch } from "@maipai/ui/src/ui/switch";
import { Label } from "@maipai/ui/src/dashboard/components/ui/label";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { api } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

/** A per-robot admin switch for any robot whose program Home runs: while on, that robot's program opens its developer tool
 * routes to this computer only. Off unless an admin turns it on; changing it restarts that one robot's program. */
export function RobotDevTools({ deviceId, name, enabled }: { deviceId: string; name: string; enabled: boolean | undefined }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (enabled === undefined) return null;
  async function change(next: boolean): Promise<void> {
    setBusy(true);
    setNote(null);
    setProblem(null);
    try {
      await api.setRobotDevTools(deviceId, next);
      await queryClient.invalidateQueries({ queryKey: ["robot-software", deviceId] });
      setNote(next
        ? i18n._({ id: "Developer tools are on for {name}. Its program is restarting and will be back in about a minute.", message: "Developer tools are on for {name}. Its program is restarting and will be back in about a minute.", values: { name } })
        : i18n._({ id: "Developer tools are off for {name}. Its program is restarting and will be back in about a minute.", message: "Developer tools are off for {name}. Its program is restarting and will be back in about a minute.", values: { name } }));
    } catch (error) {
      setProblem(errorLine(error, i18n._({ id: "Could not change developer tools for {name}. Check that Home is running, then try again.", message: "Could not change developer tools for {name}. Check that Home is running, then try again.", values: { name } })));
    } finally { setBusy(false); }
  }
  return (
    <div data-testid="robot-dev-tools" className="flex flex-col gap-2">
      <p className="text-body font-medium">{i18n._({ id: "Developer tools", message: "Developer tools" })}</p>
      <Label htmlFor={`dev-tools-${deviceId}`}>
        <Switch id={`dev-tools-${deviceId}`} checked={enabled} disabled={busy} onCheckedChange={(next) => void change(next)} />
        {i18n._({ id: "Allow developer tools on this robot", message: "Allow developer tools on this robot" })}
      </Label>
      <p className="text-body text-muted-foreground">{i18n._({ id: "For testing and repair. While on, programs on the Home computer itself can run this robot's test tools. Leave it off for everyday use. Changing it restarts the robot's program.", message: "For testing and repair. While on, programs on the Home computer itself can run this robot's test tools. Leave it off for everyday use. Changing it restarts the robot's program." })}</p>
      {note ? <p className="text-body text-muted-foreground" role="status">{note}</p> : null}
      {problem ? <Alert variant="destructive"><AlertDescription>{problem}</AlertDescription></Alert> : null}
    </div>
  );
}
