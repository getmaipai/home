import { i18n } from "@lingui/core";
import { useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

/** The dialog that shows a robot's SSH password once. A plain function, not a component, so no wrapper is built around the kit Dialog (RULES 9).
 * It cannot be dismissed by Escape or an outside click; only "Done" closes it, and "Done" waits for the "I saved it" tick. The password lives in the caller's state only. */
export function robotPasswordShownDialog(password: string, onClose: () => void) {
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent showCloseButton={false} onInteractOutside={(e) => e.preventDefault()} onEscapeKeyDown={(e) => e.preventDefault()}>
        <PasswordShownBody password={password} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

function PasswordShownBody({ password, onClose }: { password: string; onClose: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(password); setCopied(true); } catch { setCopied(false); }
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>{i18n._({ id: "Save the robot's password", message: "Save the robot's password" })}</DialogTitle>
        <DialogDescription>{i18n._({ id: "This is the password Home just set on the robot. You will need it to sign in to the robot yourself.", message: "This is the password Home just set on the robot. You will need it to sign in to the robot yourself." })}</DialogDescription>
      </DialogHeader>
      <div className="flex items-center gap-2">
        <code data-testid="robot-password" className="min-w-0 flex-1 select-all break-all rounded-md bg-muted px-3 py-2 text-body">{password}</code>
        <Button variant="outline" onClick={() => void copy()}>{copied ? i18n._({ id: "Copied", message: "Copied" }) : i18n._({ id: "Copy", message: "Copy" })}</Button>
      </div>
      <StatusCard kind="problem" title={i18n._({ id: "Shown once", message: "Shown once" })} line={i18n._({ id: "Home will not show this again on this screen. You can show it later from this robot's Access tab by entering your own passcode.", message: "Home will not show this again on this screen. You can show it later from this robot's Access tab by entering your own passcode." })} />
      <div className="flex items-center gap-2">
        <Checkbox id="robot-password-saved" checked={saved} onCheckedChange={(v) => setSaved(v === true)} />
        <Label htmlFor="robot-password-saved">{i18n._({ id: "I saved it", message: "I saved it" })}</Label>
      </div>
      <DialogFooter><Button disabled={!saved} onClick={onClose}>{i18n._({ id: "Done", message: "Done" })}</Button></DialogFooter>
    </>
  );
}

/** Access tab action: the admin re-enters their own passcode, then sees the saved password once. Nothing is kept after the dialog closes. */
export function ShowRobotPassword({ deviceId }: { deviceId: string }) {
  const [asking, setAsking] = useState(false);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  function close() { setAsking(false); setSecret(""); setError(null); setShown(null); }
  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const result = await api.revealRobotPassword(deviceId, secret);
      setSecret("");
      setShown(result.password);
    } catch (err) {
      setSecret("");
      setError(errorLine(err, i18n._({ id: "Could not show the password. Check your passcode and try again.", message: "Could not show the password. Check your passcode and try again." })));
    } finally { setBusy(false); }
  }
  return (
    <>
      <Button variant="outline" onClick={() => setAsking(true)}>{i18n._({ id: "Show saved robot password", message: "Show saved robot password" })}</Button>
      {asking && shown === null ? (
        <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{i18n._({ id: "Show saved robot password", message: "Show saved robot password" })}</DialogTitle>
              <DialogDescription>{i18n._({ id: "Enter your own PIN or password to see it.", message: "Enter your own PIN or password to see it." })}</DialogDescription>
            </DialogHeader>
            <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (secret && !busy) void submit(); }}>
              <Label htmlFor={`reveal-secret-${deviceId}`}>{i18n._({ id: "Your PIN or password", message: "Your PIN or password" })}</Label>
              <Input id={`reveal-secret-${deviceId}`} type="password" autoComplete="current-password" value={secret} onChange={(e) => setSecret(e.target.value)} disabled={busy} />
              {error ? <StatusCard kind="problem" title={i18n._({ id: "Needs a look", message: "Needs a look" })} line={error} /> : null}
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={close} disabled={busy}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
                <Button type="submit" disabled={busy || !secret}>{i18n._({ id: "Show password", message: "Show password" })}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
      {shown !== null ? robotPasswordShownDialog(shown, close) : null}
    </>
  );
}
