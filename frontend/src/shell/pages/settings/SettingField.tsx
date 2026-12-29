import { i18n } from "@lingui/core";
import { languageName, settingDoes, settingLabel, settingOptionLabel, settingOptionNote, settingReason, settingState } from "../../../lib/settingCopy";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { MergedSetting } from "@maipai/ui/src/settings/groupSettings";
import type { ResolvedSetting } from "@/lib/api";
import { titleCaseOption } from "@maipai/ui/src/settings/SettingField";
import { Input } from "@maipai/ui/src/ui/input";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@maipai/ui/src/ui/select";
import { Switch } from "@maipai/ui/src/ui/switch";
import { Button } from "@maipai/ui/src/ui/button";
import { ItemDescription } from "@maipai/ui/src/dashboard/components/ui/item";
import { OptionMultiSelect } from "@maipai/ui/src/settings/OptionMultiSelect";
import { PersonMultiSelect } from "@/shell/pages/settings/PersonMultiSelect";
import { LocationSetting } from "@/shell/pages/settings/placeAdapter";
import { requestBrowserAlertPermission } from "@/shell/BrowserAlerts";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/dashboard/components/ui/dialog";
import { FieldError } from "@maipai/ui/src/dashboard/components/ui/field";

/** SHELL-05's own per-key control: the registry-selector-to-primitive
 * mapping docs/SETTINGS.md's generic renderer calls for, pointed at the
 * template's own shipped form primitives (`@maipai/ui/src/dashboard/
 * components/ui/{input,select,switch,button}`) instead of the kit's
 * pre-shadcndashboard ones `@maipai/ui/src/settings/SettingField.tsx`
 * (a Home/kit-authored file, not a vendored one) already uses. Mirrors
 * that file's own behavior selector by selector - boolean/select/
 * number/text/secret, the same draft/commit/reset logic, the same
 * write-only secret flow, the same "not supported yet" fallback for a
 * selector with no real registry key today (duration/entity/area/
 * media, and a scalar `person` with no `range.multiple`) - reusing its
 * two pure exported helpers (`titleCaseOption`, `localeDisplayName`)
 * rather than redefining them. NOTIFY-SHARE-02 adds the one real
 * exception: `person` WITH `range.multiple: true` renders
 * PersonMultiSelect, this file's own new control (see its header) -
 * the kit's `SettingField.tsx` still has no such case, an accepted gap
 * of the same shape SHELL-05's own duplication paragraph already names.
 * A named, accepted duplication
 * (docs/plans/shell-on-shadcndashboard-2026-09-21.md's own SHELL-05 gap
 * paragraph): the field logic lives in two places. */
const SECRETS_WITH_DEDICATED_FLOWS = new Set(["voice.hf_token"]);

interface SettingFieldProps {
  setting: MergedSetting;
  onChange: (value: unknown) => Promise<boolean>;
  onReset: () => void;
  disabled?: boolean;
  /** NOTIFY-SHARE-02: the signed-in viewer's own id, threaded down from
   * SettingsRenderer's `scopeValue` - dropped from a person
   * multi-select's own option list (see PersonMultiSelect's header).
   * Unused by every other selector. */
  selfPersonId?: string;
  optionsFrom?: Readonly<Record<string, readonly { value: string; label: string }[]>>;
  /** CHAT-12: the plain-words reason this field's last save was rejected, drawn under the field (same shape as the kit row's `error`). */
  error?: string;
  /** Called when the person starts a new edit, so the host clears `error`. */
  onEdit?: () => void;
}

export function SettingField({ setting, onChange: saveChange, onReset, disabled, selfPersonId, optionsFrom, error, onEdit }: SettingFieldProps) {
  const { def } = setting;
  // A byte cap is stored in bytes and read and typed in GB (the registry's display_scale).
  const displayScale = (def as typeof def & { display_scale?: number }).display_scale ?? 1;
  const inDisplayUnits = (value: unknown) => typeof value === "number" && displayScale !== 1 ? String(value / displayScale) : String(value ?? "");
  const onChange = (value: unknown) => { onEdit?.(); return saveChange(value); };
  const errorId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  // The error line is linked to the field's control by aria-describedby.
  useEffect(() => {
    const control = rowRef.current?.querySelector<HTMLElement>("input, textarea, button[role=combobox], [role=switch], [role=combobox]");
    if (!control || !error) return;
    const before = control.getAttribute("aria-describedby");
    control.setAttribute("aria-describedby", before ? `${before} ${errorId}` : errorId);
    return () => { if (before) control.setAttribute("aria-describedby", before); else control.removeAttribute("aria-describedby"); };
  }, [error, errorId]);
  const resolved = setting.resolved as MergedSetting["resolved"] & Pick<ResolvedSetting, "does" | "state" | "reason"> & { locked?: boolean };
  // A guardian holds this switch for a minor: the minor sees it, with who sets it, and cannot change it.
  const held = resolved.locked === true && (def.key === "coding.person.terminal" || def.key === "brief.teen.enabled");
  if (held) disabled = true;
  const canReset = resolved.source === "user" && !held;

  const [secretEditing, setSecretEditing] = useState(false);
  const [secretDraft, setSecretDraft] = useState("");
  const [secretSaving, setSecretSaving] = useState(false);
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [companionsOffOpen, setCompanionsOffOpen] = useState(false);
  const [valueEditing, setValueEditing] = useState(false);
  const [valueDraft, setValueDraft] = useState(inDisplayUnits(resolved.value));
  const [valueSaving, setValueSaving] = useState(false);

  async function commitSecret() {
    if (!secretDraft) return;
    setSecretSaving(true);
    const ok = await onChange(secretDraft);
    setSecretSaving(false);
    if (ok) {
      setSecretDraft("");
      setSecretEditing(false);
    }
  }

  useEffect(() => {
    if (!valueEditing) setValueDraft(inDisplayUnits(resolved.value));
  }, [resolved.value, valueEditing]);

  async function commitValueDraft() {
    const trimmed = valueDraft.trim();
    const blankAllowed = def.selector === "text" && def.default === "" && String(resolved.value ?? "") !== "";
    if (trimmed === "" && !blankAllowed) return;
    let value: unknown = trimmed;
    if (def.selector === "number") {
      const n = Number(trimmed);
      if (trimmed === "" || Number.isNaN(n)) return;
      value = n * displayScale;
    }
    setValueSaving(true);
    const ok = await onChange(value);
    setValueSaving(false);
    if (ok) setValueEditing(false);
  }

  async function handleSwitchChange(value: boolean) {
    if (def.key === "companions.allowed" && !value) {
      setCompanionsOffOpen(true);
      return;
    }
    setPermissionMessage(null);
    if (def.key === "notifications.browser.enabled" && value) {
      if (typeof Notification === "undefined" || !("serviceWorker" in navigator)) {
        setPermissionMessage("This browser cannot show system alerts.");
        return;
      }
      if (!(await requestBrowserAlertPermission(() => Notification.requestPermission(), value))) {
        setPermissionMessage("Browser permission was not granted, so alerts are off.");
        return;
      }
    }
    onChange(value);
  }

  let control: ReactNode;
  if (resolved.secret && SECRETS_WITH_DEDICATED_FLOWS.has(def.key)) {
    control = <span className="text-sm text-muted-foreground">{resolved.isSet ? i18n._({ id: "Set", message: "Set" }) : i18n._({ id: "Not set", message: "Not set" })}</span>;
  } else if (resolved.secret) {
    // The stored value is never shown; a new one is typed in a dialog (settings redesign, section 6).
    const closeSecret = () => {
      if (secretSaving) return;
      setSecretDraft("");
      setSecretEditing(false);
    };
    control = (
      <div className="flex items-center gap-3">
        <span className="text-sm text-muted-foreground">{resolved.isSet ? i18n._({ id: "Set", message: "Set" }) : i18n._({ id: "Not set", message: "Not set" })}</span>
        <Button type="button" variant="outline" disabled={disabled} onClick={() => setSecretEditing(true)}>
          {resolved.isSet ? i18n._({ id: "Change", message: "Change" }) : i18n._({ id: "Set", message: "Set" })}
        </Button>
        <Dialog open={secretEditing} onOpenChange={(open) => { if (!open) closeSecret(); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{settingLabel(def)}</DialogTitle>
            </DialogHeader>
            <Input
              type="password"
              placeholder={i18n._({ id: "Paste the new value", message: "Paste the new value" })}
              value={secretDraft}
              disabled={secretSaving}
              onChange={(e) => setSecretDraft(e.target.value)}
              aria-label={settingLabel(def)}
              autoComplete="off"
            />
            <DialogFooter>
              <Button type="button" variant="outline" disabled={secretSaving} onClick={closeSecret}>
                {i18n._({ id: "Cancel", message: "Cancel" })}
              </Button>
              <Button type="button" disabled={secretSaving || !secretDraft} onClick={commitSecret}>
                {secretSaving ? i18n._({ id: "Saving…", message: "Saving…" }) : i18n._({ id: "Save", message: "Save" })}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  } else if (def.selector === "boolean") {
    control = <><Switch size="lg" checked={Boolean(resolved.value)} onCheckedChange={handleSwitchChange} disabled={disabled} aria-label={settingLabel(def)} />{permissionMessage ? <span role="status" className="text-sm text-muted-foreground">{permissionMessage}</span> : null}</>;
  } else if (def.selector === "select" && (def.range as { multiple?: boolean } | undefined)?.multiple) {
    control = (
      <OptionMultiSelect
        value={(resolved.value as string[] | undefined) ?? []}
        options={(def.range as { options?: string[] }).options ?? []}
        labels={(def as { copy?: { option_labels?: Record<string, string> } }).copy?.option_labels}
        onValueChange={onChange}
        disabled={disabled}
        ariaLabel={settingLabel(def)}
      />
    );
  } else if (def.selector === "select") {
    const options = (def.range as { options?: string[] } | undefined)?.options ?? [];
    const source = (def.range as { options_from?: string } | undefined)?.options_from;
    const runtimeOptions = source ? optionsFrom?.[source] : undefined;
    const optionDescriptions = (def as { copy?: { options?: Record<string, string> } }).copy?.options;
    const optionLabels = (def as { copy?: { option_labels?: Record<string, string> } }).copy?.option_labels;
    // MINOR-TOPICS-01e: a key's spec copy names its options in plain words; titleCaseOption is the fallback.
    const actionModeLabels = ["tools.remind.mode", "tools.timer.mode", "tools.house.mode", "tools.lists.mode"].includes(def.key)
      ? { do: "Do it at once", ask: "Ask first", never: "Never" }
      : undefined;
    const getLabel = (option: string) => {
      const actionLabel = actionModeLabels?.[option as keyof typeof actionModeLabels];
      if (actionLabel) return settingOptionLabel(def, option, actionLabel);
      if (option === "until_storage_threshold") return i18n._({ id: "Until storage runs low", message: "Until storage runs low" });
      if (def.key === "person.locale" && option === "household") return i18n._({ id: "Household language", message: "Household language" });
      if (def.key === "household.locale" || def.key === "person.locale") return languageName(option);
      return settingOptionLabel(def, option, optionLabels?.[option] ?? titleCaseOption(option));
    };
    control = (
      <Select value={String(resolved.value)} onValueChange={onChange} disabled={disabled || Boolean(source && !runtimeOptions && !source.startsWith("models."))}>
        <SelectTrigger aria-label={settingLabel(def)}>
          <span data-slot="select-value">{getLabel(String(resolved.value))}</span>
        </SelectTrigger>
        <SelectContent>
          {runtimeOptions ? runtimeOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>) : options.map((option) => (
            <SelectItem key={option} value={option}>{optionDescriptions?.[option] ? settingOptionNote(def, option, optionDescriptions[option]!) : getLabel(option)}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  } else if (["number", "time", "text"].includes(def.selector)) {
    const timeNotSet = def.selector === "time" && resolved.value == null;
    const currentValue = displayScale === 1
      ? String(resolved.value ?? "")
      : resolved.value ? `${inDisplayUnits(resolved.value)} GB` : "";
    const closeValue = () => {
      if (valueSaving) return;
      setValueDraft(inDisplayUnits(resolved.value));
      setValueEditing(false);
    };
    const range = def.range as { min?: number; max?: number } | undefined;
    control = (
      <div className="flex items-center gap-3">
        <span className="min-w-0 max-w-64 truncate text-supporting text-muted-foreground">{timeNotSet ? i18n._({ id: "Not set", message: "Not set" }) : currentValue || i18n._({ id: "Not set", message: "Not set" })}</span>
        <Button type="button" variant="outline" disabled={disabled} onClick={() => { setValueDraft(inDisplayUnits(resolved.value)); setValueEditing(true); }}>
          {i18n._({ id: "Change", message: "Change" })}
        </Button>
        {def.selector === "time" && resolved.value == null && def.key.includes(".quiet_hours.") ? <>
          <span className="text-sm text-muted-foreground">{i18n._({ id: "Inheriting household hours", message: "Inheriting household hours" })}</span>
          <Button type="button" variant="link" onClick={onReset} disabled={disabled}>{i18n._({ id: "Use household hours", message: "Use household hours" })}</Button>
        </> : null}
        {def.selector === "time" && resolved.value != null && def.default === null && !def.key.includes(".quiet_hours.") ? <Button type="button" variant="link" onClick={onReset} disabled={disabled}>{i18n._({ id: "Clear", message: "Clear" })}</Button> : null}
        <Dialog open={valueEditing} onOpenChange={(open) => { if (!open) closeValue(); }}>
          <DialogContent>
            <DialogHeader><DialogTitle>{settingLabel(def)}</DialogTitle></DialogHeader>
            {def.selector === "number" ? <Input type="number" min={range?.min == null ? undefined : range.min / displayScale} max={range?.max == null ? undefined : range.max / displayScale} step={displayScale === 1 ? undefined : "any"} value={valueDraft} disabled={disabled || valueSaving} onChange={(e) => { setValueDraft(e.target.value); onEdit?.(); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void commitValueDraft(); } }} aria-label={settingLabel(def)} /> : null}
            {def.selector === "time" ? <Input type="time" value={valueDraft} disabled={disabled || valueSaving} onChange={(e) => { setValueDraft(e.target.value); onEdit?.(); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void commitValueDraft(); } }} aria-label={def.key} /> : null}
            {def.selector === "text" && def.key === "chat.talk_preferences" ? <>{<Textarea value={valueDraft} disabled={disabled || valueSaving} onChange={(e) => { setValueDraft(e.target.value); onEdit?.(); }} maxLength={600} aria-label={settingLabel(def)} />}{def.help ? <ItemDescription clamp={false}>{def.help}</ItemDescription> : null}</> : null}
            {def.selector === "text" && def.key !== "chat.talk_preferences" ? <Input value={valueDraft} disabled={disabled || valueSaving} onChange={(e) => { setValueDraft(e.target.value); onEdit?.(); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void commitValueDraft(); } }} aria-label={settingLabel(def)} /> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={valueSaving} onClick={closeValue}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
              <Button type="button" disabled={disabled || valueSaving} onClick={commitValueDraft}>{valueSaving ? i18n._({ id: "Saving…", message: "Saving…" }) : i18n._({ id: "Save", message: "Save" })}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  } else if (def.selector === "person" && (def.range as { multiple?: boolean } | undefined)?.multiple) {
    // NOTIFY-SHARE-02: the one real key on this selector today
    // (notifications.file_shared.muted_senders) - see PersonMultiSelect's
    // own header for why this composes the kit's Combobox/Chips rather
    // than a hand-built widget.
    control = (
      <PersonMultiSelect
        value={(resolved.value as string[] | undefined) ?? []}
        onValueChange={onChange}
        disabled={disabled}
        excludePersonId={selfPersonId}
        ariaLabel={settingLabel(def)}
      />
    );
  } else if (def.selector === "location") {
    control = <LocationSetting def={def} value={resolved.value} onChange={onChange} disabled={disabled} />;
  } else {
    return null;
  }

  return (
    <>
    <div className="flex min-h-14 flex-col items-start gap-2 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        {def.key === "companions.allowed" ? <span className="flex min-h-12 items-center text-row">{settingLabel(def)}</span> : <span className="text-row">{def.key === "storage.household.cap_bytes" ? i18n._({ id: "Household storage cap", message: "Household storage cap" }) : settingLabel(def)}</span>}
        {resolved.does && !["do", "ask"].includes(resolved.does) ? <ItemDescription clamp={false}>{settingDoes(def, resolved.does)}</ItemDescription> : null}
        {resolved.state && !["do", "ask"].includes(resolved.state) ? <ItemDescription clamp={false}>{settingState(resolved.state)}</ItemDescription> : null}
        {resolved.reason ? <ItemDescription clamp={false}>{settingReason(resolved.reason)}</ItemDescription> : null}
        {held ? <ItemDescription clamp={false}>{i18n._({ id: "Set by a guardian", message: "Set by a guardian" })}</ItemDescription> : null}
        {canReset ? (
          <Button type="button" variant="link" onClick={onReset} disabled={disabled}>
            {i18n._({ id: "Reset to default", message: "Reset to default" })}
          </Button>
        ) : null}
      </div>
      <div ref={rowRef} className="w-full min-w-0 sm:w-auto sm:shrink-0">{control}{error ? <FieldError id={errorId}>{error}</FieldError> : null}</div>
    </div>
    <AlertDialog open={companionsOffOpen} onOpenChange={setCompanionsOffOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{settingLabel(def)}</AlertDialogTitle>
          <AlertDialogDescription>{i18n._({ id: "The person may have grown attached to their AI companions. Turn them off with care. Their companion and personality data will be kept.", message: "The person may have grown attached to their AI companions. Turn them off with care. Their companion and personality data will be kept." })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { void onChange(false); }}>{i18n._({ id: "Turn off", message: "Turn off" })}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
