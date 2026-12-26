import { i18n } from "@lingui/core";
import { useLocation } from "react-router-dom";
import { Page } from "@maipai/ui/src/primitives/Page";
import type { Roster } from "@/lib/api";
import { isAdultRole } from "@/lib/audience";
import { OwnMemories } from "@/apps/memory/PersonMemories";

/** MEM-08: `/memory` is an app of its own. It draws the same memories list Settings > Data shows (`OwnMemories`, unchanged),
 * so there is one definition; `?ids=` (a chat memory chip, a search result) narrows it exactly as it does there. */
export function MemoryPage({ person }: { person: Roster }) {
  const ids = new URLSearchParams(useLocation().search).get("ids");
  return (
    <Page title={i18n._({ id: "Memories", message: "Memories" })}>
      <OwnMemories filterIds={ids ? new Set(ids.split(",")) : null} actorIsAdult={isAdultRole(person.role)} />
    </Page>
  );
}
