import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { Switch } from "@maipai/ui/src/ui/switch";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, type PersonRosterEntry } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

const KEY = "brief.teen.enabled";
const queryKey = (personId: string) => ["teen-brief", personId] as const;

/** HOME-04: a guardian's switch for a teen's read-only morning brief. Only for a teen: the hub returns no row for anyone else, and then nothing is drawn.
 * The brief shows the teen's own reminders, to-dos, creations and the weather. It never shows mail or anyone else's things and it cannot act. */
export function PersonMorningBrief({ target, onSaved }: { target: PersonRosterEntry; onSaved?: () => void }) {
  const client = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const row = useQuery({ queryKey: queryKey(target.id), queryFn: () => api.personTeenBrief(target.id), retry: false });
  const current = row.data?.find((item) => item.key === KEY);
  if (!current) return null;
  const name = target.display_name;
  const change = async (next: boolean) => {
    setError(null);
    try {
      await api.setSetting(`person:${target.id}`, KEY, next);
      onSaved?.();
    } catch (reason) {
      setError(errorLine(reason, i18n._({ id: "Could not change the morning brief. Try again.", message: "Could not change the morning brief. Try again." })));
    } finally {
      await client.invalidateQueries({ queryKey: queryKey(target.id) });
    }
  };
  return <section className="flex flex-col gap-3" aria-labelledby="person-access-brief" data-testid="person-teen-brief">
    <h3 id="person-access-brief" className="text-section">{i18n._({ id: "Morning brief", message: "Morning brief" })}</h3>
    <ItemGroup variant="card">
      <Item>
        <ItemContent>
          <ItemTitle>{i18n._({ id: "Morning brief for {name}", message: "Morning brief for {name}", values: { name } })}</ItemTitle>
          <ItemDescription clamp={false}>{i18n._({ id: "A short read-only note at 7 each morning: {name}'s own reminders, to-dos, finished creations and the weather. For example: Math worksheet due Friday. It never shows mail, anyone else's things or linked accounts, and it cannot do anything.", message: "A short read-only note at 7 each morning: {name}'s own reminders, to-dos, finished creations and the weather. For example: Math worksheet due Friday. It never shows mail, anyone else's things or linked accounts, and it cannot do anything.", values: { name } })}</ItemDescription>
          {current.reason ? <ItemDescription clamp={false}>{current.reason}</ItemDescription> : null}
        </ItemContent>
        <ItemActions>
          <Switch size="lg" checked={current.value === true} onCheckedChange={(next) => { void change(next === true); }} aria-label={i18n._({ id: "Morning brief for {name}", message: "Morning brief for {name}", values: { name } })} />
        </ItemActions>
      </Item>
    </ItemGroup>
    {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
  </section>;
}
