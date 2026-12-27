import { i18n } from "@lingui/core";
import { useLocation } from "react-router-dom";
import { Page } from "@maipai/ui/src/primitives/Page";
import type { Roster } from "@/lib/api";
import { isAdultRole } from "@/lib/audience";
import { OwnMemories } from "@/apps/memory/PersonMemories";
import { LearnedFacts, useLearnedFacts } from "@/apps/memory/LearnedFacts";

/** MEM-08: `/memory` is an app of its own. It draws the same memories list Settings > Data shows (`OwnMemories`, unchanged),
 * so there is one definition; `?ids=` (a chat memory chip, a search result) narrows it exactly as it does there. */
export function MemoryPage({ person }: { person: Roster }) {
  const ids = new URLSearchParams(useLocation().search).get("ids");
  const learned = useLearnedFacts(person.id);
  // A learned fact is shown once, in its own section: editing it there keeps what it was learned from. `?ids=` shows the plain list.
  const learnedIds = new Set(learned.facts.map((f) => f.id));
  return (
    <Page title={i18n._({ id: "Memories", message: "Memories" })}>
      <div className="flex flex-col gap-8 pt-4">
        {!ids ? <LearnedFacts personId={person.id} /> : null}
        <OwnMemories filterIds={ids ? new Set(ids.split(",")) : null} actorIsAdult={isAdultRole(person.role)} excludeIds={ids ? undefined : learnedIds} />
      </div>
    </Page>
  );
}
