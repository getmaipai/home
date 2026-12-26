import { i18n } from "@lingui/core";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@maipai/ui/src/dashboard/components/ui/field";
import { Select } from "@maipai/ui/src/primitives/Select";
import {
  Combobox, ComboboxCollection, ComboboxContent, ComboboxEmpty, ComboboxGroup, ComboboxInput, ComboboxItem, ComboboxLabel, ComboboxList,
} from "@maipai/ui/src/dashboard/components/ui/combobox";
import { companionGroups, NONE_COMPANION, type CompanionEntry, type CompanionGroup } from "@/apps/settings/robotCompanionGroups";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Button } from "@maipai/ui/src/ui/button";
import { api, type RobotCompanionInfo, type StackVoice } from "@/lib/api";
import { voiceFriendlyName } from "@/lib/voice/voiceBrowserRows";
import { errorLine } from "@/lib/hubReachability";

const CONTROLS = ["child", "teen", "adult"] as const;
const controlsLabel = (): Record<string, string> => ({ child: i18n._({ id: "Child controls", message: "Child controls" }), teen: i18n._({ id: "Teen controls", message: "Teen controls" }), adult: i18n._({ id: "Adult controls", message: "Adult controls" }) });
const controlsNote = (): Record<string, string> => ({
  child: i18n._({ id: "Every child protection applies, whichever companion is chosen.", message: "Every child protection applies, whichever companion is chosen." }),
  teen: i18n._({ id: "Teen protections apply, whichever companion is chosen. Still no adult content.", message: "Teen protections apply, whichever companion is chosen. Still no adult content." }),
  adult: i18n._({ id: "Adult answers. Any companion can be chosen.", message: "Adult answers. Any companion can be chosen." }),
});

/** "Speaking in Alba, from the companion Rivet." The voice the robot uses and why. */
function speakingLine(speaking: RobotCompanionInfo["speaking"], voices: StackVoice[]): string {
  const voice = speaking.voice_id === "default" ? null : voices.find((entry) => entry.id === speaking.voice_id);
  const name = speaking.voice_id === "default" ? i18n._({ id: "Home's default voice", message: "Home's default voice" }) : voice ? voiceFriendlyName(voice) : i18n._({ id: "a voice made at home", message: "a voice made at home" });
  if (speaking.source === "companion") return i18n._({ id: "Speaking in {name}, from the companion {companion}.", message: "Speaking in {name}, from the companion {companion}.", values: { name, companion: speaking.companion_name ?? i18n._({ id: "you chose", message: "you chose" }) } });
  if (speaking.source === "robot") return i18n._({ id: "Speaking in {name}, this robot's own voice.", message: "Speaking in {name}, this robot's own voice.", values: { name } });
  return speaking.voice_id === "default" ? i18n._({ id: "Speaking in Home's default voice.", message: "Speaking in Home's default voice." }) : i18n._({ id: "Speaking in {name}, Home's default voice.", message: "Speaking in {name}, Home's default voice.", values: { name } });
}

/** ROBOT-COMPANION-01: an admin picks a robot's controls and its companion. The robot's controls set which protections apply, whatever
 * the companion; a companion for everyone adapts to them, a teen or adult companion needs those controls. Only the companions the controls allow are listed, and the hub
 * refuses the rest with a sentence that says what to do (shown here as the destructive Alert). */
export function RobotCompanionChoices({ deviceId }: { deviceId: string }) {
  const [info, setInfo] = useState<RobotCompanionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [voices, setVoices] = useState<StackVoice[]>([]);
  const [voicesError, setVoicesError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void api.stackVoices().then((result) => { if (active) setVoices(result.voices); })
      .catch((failure: unknown) => { if (active) setVoicesError(errorLine(failure, i18n._({ id: "Could not load the voice list. Check the connection and reload.", message: "Could not load the voice list. Check the connection and reload." }))); });
    return () => { active = false; };
  }, []);
  const load = useCallback(async () => {
    try { setInfo(await api.robotCompanion(deviceId)); }
    catch (failure) { setError(errorLine(failure, i18n._({ id: "Could not load this robot's companion. Check the connection and try again.", message: "Could not load this robot's companion. Check the connection and try again." }))); }
  }, [deviceId]);
  useEffect(() => { void load(); }, [load]);

  async function save(key: "robot.controls" | "robot.companion.id" | "robot.voice.id", value: string): Promise<void> {
    setBusy(true);
    setError(null);
    try { await api.setSetting(`device:${deviceId}`, key, value); await load(); }
    catch (failure) { setError(errorLine(failure, i18n._({ id: "Could not save this. Check the connection and try again.", message: "Could not save this. Check the connection and try again." }))); }
    finally { setBusy(false); }
  }

  return (
    <Section heading={i18n._({ id: "Companion and controls", message: "Companion and controls" })}>
      {!info ? (error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null) : <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`robot-controls-${deviceId}`}>{i18n._({ id: "Controls", message: "Controls" })}</FieldLabel>
          <Select aria-label={i18n._({ id: "Controls", message: "Controls" })} value={info.controls} options={[...CONTROLS]} getLabel={(value) => controlsLabel()[value] ?? value} disabled={busy} onValueChange={(value) => void save("robot.controls", value)} />
          <FieldDescription>{controlsNote()[info.controls]}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`robot-companion-${deviceId}`}>{i18n._({ id: "Companion", message: "Companion" })}</FieldLabel>
          <Combobox<CompanionEntry>
            items={companionGroups(info.companions)}
            value={companionGroups(info.companions).flatMap((group) => group.items).find((entry) => entry.id === (info.companion_id || NONE_COMPANION)) ?? null}
            onValueChange={(entry) => { if (entry) void save("robot.companion.id", entry.id === NONE_COMPANION ? "" : entry.id); }}
            itemToStringLabel={(entry) => entry.label}
            isItemEqualToValue={(a, b) => a.id === b.id}
            disabled={busy}
          >
            <ComboboxInput aria-label={i18n._({ id: "Companion", message: "Companion" })} placeholder={i18n._({ id: "Search synths and people", message: "Search synths and people" })} disabled={busy} />
            <ComboboxContent>
              <ComboboxEmpty>{i18n._({ id: "No companion matches. Try a person's name or a synth's name.", message: "No companion matches. Try a person's name or a synth's name." })}</ComboboxEmpty>
              <ComboboxList>
                {(group: CompanionGroup) => (
                  <ComboboxGroup key={group.value} items={group.items}>
                    <ComboboxLabel>{group.value}</ComboboxLabel>
                    <ComboboxCollection>{(entry: CompanionEntry) => <ComboboxItem key={entry.id} value={entry}>{entry.label}</ComboboxItem>}</ComboboxCollection>
                  </ComboboxGroup>
                )}
              </ComboboxList>
            </ComboboxContent>
          </Combobox>
          <FieldDescription>{i18n._({ id: "The companion sets how this robot talks. The controls above set which protections apply. Who is speaking does not change either. A teen or adult companion is listed only when the controls allow it.", message: "The companion sets how this robot talks. The controls above set which protections apply. Who is speaking does not change either. A teen or adult companion is listed only when the controls allow it." })}</FieldDescription>
        </Field>
        <FieldDescription>{info.guise ? `Taking on ${info.guise}.` : speakingLine(info.speaking, voices)}</FieldDescription>
        {!info.guise && info.companion_id && info.speaking.source === "robot" ? (
          <Alert>
            <AlertDescription>
              {i18n._({ id: "This robot's own voice is what speaks. The companion's own voice is not used while this robot has a voice of its own.", message: "This robot's own voice is what speaks. The companion's own voice is not used while this robot has a voice of its own." })}{" "}
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void save("robot.voice.id", "default")}>{i18n._({ id: "Use the companion's voice", message: "Use the companion's voice" })}</Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {!info.home_location_set ? (
          <Alert><AlertDescription>{i18n._({ id: "The weather needs a Home location.", message: "The weather needs a Home location." })} <Link to="/settings/household?tab=general">{i18n._({ id: "Set it in Settings, Home, General.", message: "Set it in Settings, Home, General." })}</Link></AlertDescription></Alert>
        ) : null}
        {voicesError ? <Alert variant="destructive"><AlertDescription>{voicesError}</AlertDescription></Alert> : null}
        {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
      </FieldGroup>}
    </Section>
  );
}
