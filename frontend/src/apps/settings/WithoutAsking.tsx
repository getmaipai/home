import { i18n } from "@lingui/core";
import { Section } from "@maipai/ui/src/primitives/Section";
import { SettingsRenderer } from "@/shell/pages/settings/SettingsRenderer";

export const WITHOUT_ASKING_KEYS = ["tools.remind.mode", "tools.timer.mode", "tools.house.mode", "tools.lists.mode"];

/** ASSIST-SETTINGS-01: one place for what the assistant may do without asking. The rules are the ordinary household settings, drawn by
 * the one settings renderer; anything that sends or spends always asks and is not offered here. */
export function WithoutAsking() {
  return (
    <Section heading={i18n._({ id: "What it may do without asking", message: "What it may do without asking" })}>
      <p className="text-body text-muted-foreground">{i18n._({ id: "Choose for each kind of change: do it at once, ask first, or never. Safety checks may still ask first.", message: "Choose for each kind of change: do it at once, ask first, or never. Safety checks may still ask first." })}</p>
      <SettingsRenderer scope="household" scopeValue="household" includeKeys={WITHOUT_ASKING_KEYS} plainRows />
    </Section>
  );
}
