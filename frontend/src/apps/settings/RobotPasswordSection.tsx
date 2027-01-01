import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Input } from "@maipai/ui/src/ui/input";
import { Button } from "@maipai/ui/src/ui/button";
import { api, type DeviceInfo } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { robotPasswordShownDialog } from "./RobotPasswordShown";

// ROBOT-DEVICE-01: "the add flow refuses to finish while the unit's
// published default SSH password stands and rotates it into the
// credentials center." Rotation still can't happen automatically the
// moment the device row appears - it needs the admin to type the
// vendor's own published default, which this hub never stores or
// guesses - but AddRobotSection now embeds this exact row, defaulted
// open, right after a fresh pairing, so the add flow doesn't consider
// itself finished until this succeeds. The same row on a robot's own page is
// what an admin uses to rotate again later, or to catch a robot that
// was paired without going through that flow.
export function RobotPasswordRow({
  device,
  defaultOpen = false,
  openWhenNotSet = false,
  onRotated,
}: {
  device: DeviceInfo;
  defaultOpen?: boolean;
  /** Open the form on its own once the status says this robot's password is not set (the robot's Access tab). */
  openWhenNotSet?: boolean;
  onRotated?: () => void;
}) {
  const queryClient = useQueryClient();
  const statusQuery = useQuery({
    queryKey: ["robot-password-status", device.id],
    queryFn: () => api.robotPasswordStatus(device.id),
  });

  const [open, setOpen] = useState(defaultOpen);
  const notSetNow = statusQuery.data?.rotated === false;
  useEffect(() => { if (openWhenNotSet && notSetNow) setOpen(true); }, [openWhenNotSet, notSetNow]);
  // The robot's own entry knows its address once it has checked in; the admin can still change it.
  const [host, setHost] = useState(device.ipAddress ?? "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // The new password lives only in this state until the "I saved it" dialog closes.
  const [shownPassword, setShownPassword] = useState<string | null>(null);

  async function handleRotate() {
    setError(null);
    setSubmitting(true);
    try {
      const result = await api.rotateRobotPassword(device.id, host.trim(), currentPassword.trim());
      setOpen(false);
      setHost(device.ipAddress ?? "");
      setCurrentPassword("");
      setShownPassword(result.newPassword);
      await queryClient.invalidateQueries({ queryKey: ["robot-password-status", device.id] });
    } catch (err) {
      setError(errorLine(err, i18n._({ id: "Could not rotate the password.", message: "Could not rotate the password." })));
    } finally {
      setSubmitting(false);
    }
  }

  const rotated = statusQuery.data?.rotated ?? false;

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 py-1">
      {shownPassword !== null ? robotPasswordShownDialog(shownPassword, () => { setShownPassword(null); onRotated?.(); }) : null}
      <div className="flex items-center gap-2">
        <span className="truncate text-base font-medium">{device.name}</span>
        {statusQuery.data ? (
          <Badge variant={rotated ? "secondary" : "destructive"}>
          {rotated ? i18n._({ id: "Set", message: "Set" }) : i18n._({ id: "Not set", message: "Not set" })}
          </Badge>
        ) : null}
      </div>

      {!open ? <div><Button variant="outline" onClick={() => setOpen(true)}>{i18n._({ id: "Rotate password", message: "Rotate password" })}</Button></div> : null}
      {open ? (
        <div className="flex max-w-sm flex-col gap-2">
          <Input
            placeholder={i18n._({ id: "Robot's LAN address", message: "Robot's LAN address" })}
            value={host}
            onChange={(e) => setHost(e.target.value)}
            disabled={submitting}
          />
          <Input
            type="password"
            // A code review (2026-09-27) found re-pairing a
            // revoked-and-rediscovered robot could never complete: its
            // rotated password was orphaned under the deleted device
            // row, so this field demanded a vendor default that no
            // longer worked. The server now tries this device's own
            // stored credential, then the most recent one rotated at
            // this same host, before ever needing what's typed here -
            // left blank on a re-pair or a plain re-rotation, only
            // required for a genuinely new or factory-reset unit.
            placeholder={i18n._({ id: "Current password (leave blank to try the last one used)", message: "Current password (leave blank to try the last one used)" })}
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            disabled={submitting}
          />
          {error ? <StatusCard kind="problem" title={i18n._({ id: "Needs a look", message: "Needs a look" })} line={error} /> : null}
          <div className="flex gap-2">
            <Button onClick={handleRotate} disabled={submitting || !host.trim()}>
              {submitting ? i18n._({ id: "Rotating…", message: "Rotating…" }) : i18n._({ id: "Rotate", message: "Rotate" })}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={submitting}>
              {i18n._({ id: "Cancel", message: "Cancel" })}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
