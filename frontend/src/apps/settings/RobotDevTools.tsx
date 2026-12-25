import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Switch } from "@maipai/ui/src/ui/switch";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { api } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

/** A per-robot admin switch for any robot whose program Home runs: while on, that robot's program opens its developer tool
 * routes to this computer only. Off unless an admin turns it on; changing it restarts that one robot's program.
 * `enabled` is undefined until Home reports the value (nothing is shown); `supported` false is a robot the shared gateway runs,
 * which gets the reason in place of the switch. */
export function RobotDevTools({ deviceId, name, enabled, supported = true }: { deviceId: string; name: string; enabled: boolean | undefined; supported?: boolean }) {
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
  const heading = i18n._({ id: "Developer tools", message: "Developer tools" });
  const label = i18n._({ id: "Allow developer tools on this robot", message: "Allow developer tools on this robot" });
  return (
    <Section heading={heading}>
      <div data-testid="robot-dev-tools" className="flex flex-col gap-2">
        <ItemGroup variant="card" aria-label={heading}>
          <Item size="setting">
            {supported ? <>
              <ItemContent>
                <ItemTitle>{label}</ItemTitle>
                <ItemDescription clamp={false}>{i18n._({ id: "For testing and repair. While on, programs on the Home computer itself can run this robot's test tools. Leave it off for everyday use. Changing it restarts the robot's program.", message: "For testing and repair. While on, programs on the Home computer itself can run this robot's test tools. Leave it off for everyday use. Changing it restarts the robot's program." })}</ItemDescription>
              </ItemContent>
              <ItemActions><Switch aria-label={label} checked={enabled} disabled={busy} onCheckedChange={(next) => void change(next)} /></ItemActions>
            </> : <ItemContent>
              <ItemTitle>{i18n._({ id: "Not available for {name}", message: "Not available for {name}", values: { name } })}</ItemTitle>
              <ItemDescription clamp={false}>{i18n._({ id: "The shared robot gateway runs this robot's program. Home can turn developer tools on only for a robot whose program it runs by itself.", message: "The shared robot gateway runs this robot's program. Home can turn developer tools on only for a robot whose program it runs by itself." })}</ItemDescription>
            </ItemContent>}
          </Item>
        </ItemGroup>
        {note ? <p className="text-body text-muted-foreground" role="status">{note}</p> : null}
        {problem ? <Alert variant="destructive"><AlertDescription>{problem}</AlertDescription></Alert> : null}
      </div>
    </Section>
  );
}
