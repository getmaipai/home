import { i18n } from "@lingui/core";
import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { List } from "@maipai/ui/src/primitives/List";
import { Input } from "@maipai/ui/src/ui/input";
import { Button } from "@maipai/ui/src/ui/button";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { api, ApiError, type DeviceInfo, type DiscoveredRobotInfo } from "@/lib/api";
import { RobotPasswordRow } from "./RobotPasswordSection";
import { NO_VENDOR_LOGIN, robotCapabilityLabel } from "./capabilityLabels";
import { errorLine } from "@/lib/hubReachability";
import { StatusCard } from "@maipai/ui/src/elements/status-card";

const TOTP_REQUIRED_MESSAGE = "A current TOTP code is required to approve a new device";
const AWAIT_ROBOT_POLL_MS = 2000;
// quickConnect.ts's own TTL_MS for a Quick Connect request, counted from
// when it was CREATED (the robot spoke the code), not from when this
// page approved it - so this is a generous upper bound on how much
// longer the underlying request can possibly still be good for, not a
// promise of the server's own exact expiry moment. Good enough for a
// "this is clearly not happening, start over" nudge, which is all it's
// for; the real enforcement is server-side (deviceAuth.ts's redeem gate).
const CODE_TTL_MS = 5 * 60_000;

// ROBOT-DEVICE-01 (bot/docs/dev/design-reachy-mini-2026-09-27.md sections
// 9 and 10): the robot has no screen, so it speaks its own six-digit
// pairing code (or shows it on its own settings page); an admin here
// discovers it on the LAN (for reassurance - "yes, that's the one I just
// unboxed" - not because the code needs the discovery list to work) and
// types the code it spoke. This reuses Quick Connect's own existing
// /approve route unchanged: it already mints a "robot" device token
// generically (routes/quickConnect.ts's DEVICE_KINDS already includes
// "robot"), so no new pairing route exists here - only discovery is new.
// The robot's own side of this (requesting the code, polling for
// approval) is bot repo's RM-05, not this page's job.
//
// "The add flow refuses to finish while the unit's published default SSH
// password stands" (design record section 8): approving a code does not
// itself create the Device row - the robot's own poll does, asynchronously,
// once it finishes its side of Quick Connect - so this page can't just
// show the rotation form for a device id it doesn't have yet. Instead, once
// approved, it remembers which robot ids already existed and polls the
// household-wide robot list until a new one appears, then embeds
// RobotPasswordRow for exactly that device, defaulted open, and does not
// call the flow "done" until that rotation succeeds.
export function AddRobotSection({ onClose }: { onClose?: () => void } = {}) {
  const queryClient = useQueryClient();
  const discoveryQuery = useQuery<DiscoveredRobotInfo[]>({
    queryKey: ["discover-robots"],
    queryFn: () => api.discoverRobots(),
    // A browse window of a few seconds each time, not a background poll:
    // the admin opens this panel once, at pairing time, not continuously.
    staleTime: 0,
  });

  const [code, setCode] = useState("");
  const [totpToken, setTotpToken] = useState("");
  const [needsTotp, setNeedsTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [priorRobotIds, setPriorRobotIds] = useState<Set<string> | null>(null);
  const [awaitingSince, setAwaitingSince] = useState<number | null>(null);
  const [rotationDone, setRotationDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [announcedCapabilities, setAnnouncedCapabilities] = useState<string[]>([]);
  const [path, setPath] = useState<"nearby" | "gateway">("nearby");
  const [hostLabel, setHostLabel] = useState("");
  const [hostCapabilities, setHostCapabilities] = useState<string[]>([]);
  const [enrollment, setEnrollment] = useState<{ address: string; control_port: number; code: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  async function addGateway(e: FormEvent) {
    e.preventDefault(); setError(null); setSubmitting(true);
    try {
      const result = await api.createHostedRobot({ label: hostLabel.trim(), serve: "gateway", capabilities: hostCapabilities });
      if (!result.enrollment) throw new Error("Home did not return the robot setup code. Try again.");
      setEnrollment(result.enrollment);
      await queryClient.invalidateQueries({ queryKey: ["robot-devices"] });
    } catch (err) { setError(errorLine(err, i18n._({ id: "Could not add this robot. Check its name and try again.", message: "Could not add this robot. Check its name and try again." }))); }
    finally { setSubmitting(false); }
  }
  async function copyValue(name: string, value: string) {
    try { await navigator.clipboard.writeText(value); setCopied(name); setTimeout(() => setCopied(null), 1800); }
    catch { setError(i18n._({ id: "Copy is not available in this browser. Select the text and copy it.", message: "Copy is not available in this browser. Select the text and copy it." })); }
  }

  const awaitingRobot = priorRobotIds !== null && !rotationDone;
  const robotsQuery = useQuery<DeviceInfo[]>({
    queryKey: ["robot-devices"],
    queryFn: () => api.robotDevices(),
    enabled: awaitingRobot,
    refetchInterval: (query) => {
      if (query.state.status === "error") return false;
      const data = query.state.data;
      if (!data || priorRobotIds === null) return AWAIT_ROBOT_POLL_MS;
      const found = data.some((d) => !priorRobotIds.has(d.id));
      return found ? false : AWAIT_ROBOT_POLL_MS;
    },
  });
  const newRobot = awaitingRobot
    ? (robotsQuery.data ?? []).find((d) => priorRobotIds !== null && !priorRobotIds.has(d.id))
    : undefined;
  const noVendorLogin = newRobot?.capabilities.includes(NO_VENDOR_LOGIN) ?? false;
  // A code review (2026-09-27) found this flow had no way out when the
  // robot never claims the approval at all (an expired code, a reboot
  // mid-pairing, RM-05 not existing yet so nothing ever polls) - the
  // form stayed unmounted forever with only the failed-poll retry button
  // covering a different case (a poll that errors, not one that just
  // keeps succeeding with an empty list). "Start over" is available the
  // whole time waiting, not only once presumed-expired, since an admin
  // who realizes they mistyped or the robot rebooted shouldn't have to
  // wait out the clock either.
  const presumedExpired = awaitingSince !== null && Date.now() - awaitingSince > CODE_TTL_MS;
  // react-query's own structural sharing keeps the same `data` reference
  // (and skips notifying this observer at all) across a poll that keeps
  // returning an equally-empty list, so nothing here would ever
  // naturally re-render to notice presumedExpired flip true - a live
  // bug this ticking state exists purely to force, independent of
  // whether the query's own data ever changes.
  const [, forceRecheck] = useState(0);
  useEffect(() => {
    if (!awaitingRobot) return;
    const interval = setInterval(() => forceRecheck((n) => n + 1), 1000);
    return () => clearInterval(interval);
  }, [awaitingRobot]);

  function startOver() {
    setPriorRobotIds(null);
    setAwaitingSince(null);
    setRotationDone(false);
    setError(null);
    setAnnouncedCapabilities([]);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setRotationDone(false);
    // Cleared synchronously, not just reassigned once the snapshot below
    // resolves: otherwise a second pairing right after the first one's
    // rotation briefly re-derives `awaitingRobot` from the PRIOR robot's
    // now-stale snapshot before the fresh one lands, flashing "waiting for
    // the robot" with the code input already gone.
    setPriorRobotIds(null);
    setAwaitingSince(null);
    setSubmitting(true);
    try {
      // Snapshot who already exists before approving, so the poll below
      // can tell "the robot that just paired" apart from any other robot
      // already on this household.
      const existing = await api.robotDevices();
      const approval = await api.approveRobotCode(code.trim(), needsTotp ? totpToken.trim() : undefined);
      setAnnouncedCapabilities(approval.capabilities);
      setCode("");
      setTotpToken("");
      setNeedsTotp(false);
      setPriorRobotIds(new Set(existing.map((d) => d.id)));
      setAwaitingSince(Date.now());
      await queryClient.invalidateQueries({ queryKey: ["devices"] });
      await queryClient.invalidateQueries({ queryKey: ["robot-devices"] });
    } catch (err) {
      if (err instanceof ApiError && err.message === TOTP_REQUIRED_MESSAGE) {
        setNeedsTotp(true);
        setError(null);
      } else {
        setError(errorLine(err, i18n._({ id: "Could not approve that code.", message: "Could not approve that code." })));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      {!enrollment ? <div className="flex gap-2">
        <Button variant={path === "nearby" ? "default" : "outline"} onClick={() => setPath("nearby")}>{i18n._({ id: "Robot nearby", message: "Robot nearby" })}</Button>
        <Button variant={path === "gateway" ? "default" : "outline"} onClick={() => setPath("gateway")}>{i18n._({ id: "Another robot", message: "Another robot" })}</Button>
      </div> : null}
      {path === "gateway" && !enrollment ? <form className="flex flex-col gap-3" onSubmit={(e) => void addGateway(e)}>
        <label>{i18n._({ id: "Robot name", message: "Robot name" })}<Input value={hostLabel} onChange={(e) => setHostLabel(e.target.value)} required maxLength={60} /></label>
        <fieldset><legend>{i18n._({ id: "What does the robot have?", message: "What does the robot have?" })}</legend>
          {[["mic", "Microphone"], ["speaker", "Speaker"], ["screen", "Screen"], ["camera", "Camera"]].map(([value, label]) => <label key={value} className="flex items-center gap-2"><Checkbox checked={hostCapabilities.includes(value!)} onCheckedChange={(checked) => setHostCapabilities((old) => checked ? [...old, value!] : old.filter((item) => item !== value))} />{label}</label>)}
        </fieldset>
        {error ? <p role="alert" className="text-destructive">{error}</p> : null}
        <Button type="submit" disabled={submitting}>{submitting ? i18n._({ id: "Adding…", message: "Adding…" }) : i18n._({ id: "Add robot", message: "Add robot" })}</Button>
      </form> : enrollment ? <div className="flex flex-col gap-3">
        <p>{i18n._({ id: "Paste these into the robot's setup page. The code works once.", message: "Paste these into the robot's setup page. The code works once." })}</p>
        {([["Address", enrollment.address], ["Port", String(enrollment.control_port)], ["Code", enrollment.code]] as const).map(([name, value]) => <div key={name} className="flex flex-col gap-1"><span>{i18n._({ id: name, message: name })}</span><div className="flex items-center gap-2"><code>{value}</code><Button variant="outline" onClick={() => void copyValue(name, value)}>{copied === name ? i18n._({ id: "Copied", message: "Copied" }) : i18n._({ id: "Copy", message: "Copy" })}</Button></div></div>)}
        {onClose ? <Button onClick={onClose}>{i18n._({ id: "Done", message: "Done" })}</Button> : null}
      </div> : null}
      {path === "nearby" ? <>
      <p className="text-base text-muted-foreground">
        {i18n._({ id: "Turn on the robot near your Wi-Fi. It will speak a six-digit code (or show it on its own settings page) - type that code below to pair it.", message: "Turn on the robot near your Wi-Fi. It will speak a six-digit code (or show it on its own settings page) - type that code below to pair it." })}
      </p>

      <AsyncState
        data={discoveryQuery.data}
        error={discoveryQuery.isError}
        isFetching={discoveryQuery.isFetching}
        onRetry={() => discoveryQuery.refetch()}
        errorMessage={i18n._({ id: "Could not search your network for a robot.", message: "Could not search your network for a robot." })}
        loadingLabel={i18n._({ id: "Searching your network", message: "Searching your network" })}
      >
        {(robots) =>
          robots.length === 0 ? (
            <EmptyState
              icon="search"
              text={i18n._({ id: "No robot found on your network yet.", message: "No robot found on your network yet." })}
              actionLabel={i18n._({ id: "Search again", message: "Search again" })}
              onAction={() => discoveryQuery.refetch()}
            />
          ) : (
            <List
              items={robots}
              getKey={(r) => `${r.host}:${r.port}`}
              label={i18n._({ id: "Robots found on your network", message: "Robots found on your network" })}
              renderItem={(r) => (
                <div className="flex min-w-0 flex-1 flex-col gap-1 py-1">
                  <span className="truncate text-base font-medium">{r.name}</span>
                  <span className="text-sm text-muted-foreground">
                    {r.model ?? "Reachy Mini"}
                    {r.daemonVersion ? ` · v${r.daemonVersion}` : ""}
                  </span>
                </div>
              )}
            />
          )
        }
      </AsyncState>

      {!awaitingRobot ? (
        <form onSubmit={handleSubmit} className="flex max-w-sm flex-col gap-3">
          <Input
            placeholder={i18n._({ id: "Six-digit code", message: "Six-digit code" })}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            disabled={submitting}
            required
            maxLength={6}
          />
          {needsTotp ? (
            <Input
              placeholder={i18n._({ id: "Your current 2FA code", message: "Your current 2FA code" })}
              value={totpToken}
              onChange={(e) => setTotpToken(e.target.value)}
              disabled={submitting}
              required
              maxLength={6}
            />
          ) : null}
          {error ? <StatusCard kind="problem" title={i18n._({ id: "Needs a look", message: "Needs a look" })} line={error} /> : null}
          {rotationDone ? (
            <div className="flex flex-col gap-2"><p className="text-base text-primary">{i18n._({ id: "Paired and its password is rotated - it's ready to use.", message: "Paired and its password is rotated - it's ready to use." })}</p>{onClose ? <Button onClick={onClose}>{i18n._({ id: "Done", message: "Done" })}</Button> : null}</div>
          ) : null}
          <div className="flex">
            <Button type="submit" disabled={submitting}>
              {submitting ? i18n._({ id: "Pairing…", message: "Pairing…" }) : i18n._({ id: "Pair", message: "Pair" })}
            </Button>
          </div>
        </form>
      ) : newRobot ? (
        <div className="flex max-w-sm flex-col gap-2">
          {(announcedCapabilities ?? []).length > 0 ? <p className="text-body text-muted-foreground">{i18n._({ id: "Announced capabilities", message: "Announced capabilities" })}: {(announcedCapabilities ?? []).map(robotCapabilityLabel).join(", ")}</p> : null}
          {noVendorLogin ? (
            <>
              <p className="text-base text-primary">
                {i18n._({ id: "Approved and paired. No vendor password to change. It's ready to use.", message: "Approved and paired. No vendor password to change. It's ready to use." })}
              </p>
              <div className="flex">
                {onClose ? <Button onClick={onClose}>{i18n._({ id: "Done", message: "Done" })}</Button> : null}
                <Button variant="outline" onClick={startOver}>
                  {i18n._({ id: "Pair another robot", message: "Pair another robot" })}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-base text-primary">
                {i18n._({ id: "Approved and paired. It still has the vendor's published default password - rotate it now to finish adding it.", message: "Approved and paired. It still has the vendor's published default password - rotate it now to finish adding it." })}
              </p>
              <RobotPasswordRow device={newRobot} defaultOpen onRotated={() => setRotationDone(true)} />
            </>
          )}
        </div>
      ) : robotsQuery.isError ? (
        <StatusCard kind="problem" title={i18n._({ id: "Needs a look", message: "Needs a look" })} line={i18n._({ id: "Approved, but checking whether it finished pairing failed. It may still be paired - check the robot list below, or try again.", message: "Approved, but checking whether it finished pairing failed. It may still be paired - check the robot list below, or try again." })} action={{ label: i18n._({ id: "Check again", message: "Check again" }), onSelect: () => void robotsQuery.refetch() }} secondary={{ label: i18n._({ id: "Start over", message: "Start over" }), onSelect: startOver }} />
      ) : presumedExpired ? (
        <StatusCard kind="problem" title={i18n._({ id: "Needs a look", message: "Needs a look" })} line={i18n._({ id: "The robot hasn't finished pairing and the code has likely expired. Turn the robot's Wi-Fi setup back on so it speaks a fresh code, then try again.", message: "The robot hasn't finished pairing and the code has likely expired. Turn the robot's Wi-Fi setup back on so it speaks a fresh code, then try again." })} action={{ label: i18n._({ id: "Start over", message: "Start over" }), onSelect: startOver }} />
      ) : (
        <div className="flex max-w-sm flex-col items-start gap-2">
          <p className="text-base text-muted-foreground">
            {i18n._({ id: "Approved. Waiting for the robot to finish pairing on its own end…", message: "Approved. Waiting for the robot to finish pairing on its own end…" })}
          </p>
          <Button variant="ghost" onClick={startOver}>
            {i18n._({ id: "Start over", message: "Start over" })}
          </Button>
        </div>
      )}
      {onClose ? <div className="flex justify-end"><Button variant="outline" onClick={onClose} disabled={submitting}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button></div> : null}
      </> : null}
    </div>
  );
}
