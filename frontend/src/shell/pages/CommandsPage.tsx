import { CommandsSection } from "@/apps/settings/CommandsSection";
import { useTabItem } from "@/shell/tabIdentity";
import type { Roster } from "@/lib/api";

import { CommandsIcon } from "@/shell/pages/pageIcons";
export { CommandsIcon };

/** Adult command authoring; the household list lives in Home settings. */
export function CommandsPage({ person }: { person: Roster }) {
  useTabItem("Create command");
  return (
    <div className="flex flex-col gap-4">
      <CommandsSection person={person} headed={false} />
    </div>
  );
}
