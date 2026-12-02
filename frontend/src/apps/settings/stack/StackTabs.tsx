// STACK-MENU-SYNC-01: the Monitor and Maintain tabs of Settings, Stack. Each lists the screens `spec/stack/screens.json` assigns to the tab, as stubs that
// open the Stack admin (no kit page exists for them yet). Monitor also keeps the hosted browser entry and Home's Performance page (it was a tab of AI and models; it answers
// "is there enough memory"), and Maintain keeps the engine link and the engines console (installed engines, with the roles' API addresses behind a developer fold) and the Hugging Face token (it was under AI and models, Advanced); the coding admin and the assistant
// keys follow Maintain from the settings page.
import type { SettingsViewProps } from "@/shell/pages/settings/settingsViews";
import { StackScreenStubs } from "@/apps/settings/stack/StackScreenStubs";
import { HuggingFaceTokenSection } from "@/apps/settings/HuggingFaceTokenSection";
import { StackConnectionsTab } from "@/apps/settings/stack/StackConnectionsTab";
import { StackVersionTab } from "@/apps/settings/stack/StackVersionTab";
import { StackHealthPanel } from "@/apps/settings/stack/StackHealthPanel";
import { StackActivityPanel } from "@/apps/settings/stack/StackActivityPanel";
import { PerformanceSettings } from "@/apps/settings/PerformanceSettings";
import { StackBrowserTab } from "@/apps/settings/stack/StackBrowserTab";
import { EngineLinkCredentialSection } from "@/apps/settings/EngineLinkCredentialSection";
import { EnginesConsole } from "@/shell/pages/EnginesPage";

export function StackMonitor(props: SettingsViewProps) {
  return (
    <div className="flex min-w-0 flex-col gap-14">
      <StackScreenStubs tab="monitor" />
      <StackActivityPanel />
      <StackHealthPanel />
      <StackBrowserTab />
      <PerformanceSettings {...props} />
    </div>
  );
}

export function StackMaintain({ person }: SettingsViewProps) {
  return (
    <div className="flex min-w-0 flex-col gap-14">
      <StackScreenStubs tab="maintain" />
      <StackVersionTab />
      <StackConnectionsTab />
      <EngineLinkCredentialSection />
      <EnginesConsole person={person} />
      <HuggingFaceTokenSection />
    </div>
  );
}
