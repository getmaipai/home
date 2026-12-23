import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { api, type ProactiveItem } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { formatTime } from "@/lib/format";

/** PROACT-06: the things this robot said first in the last day, with one button that stops an item until it gets worse. */
export function toldLine(item: ProactiveItem): string {
  if (item.dismissed) return i18n._({ id: "Said at {time}. You asked it to stop telling you about this.", message: "Said at {time}. You asked it to stop telling you about this.", values: { time: formatTime(item.at) } });
  if (item.acknowledged) return i18n._({ id: "Said at {time}. Someone answered it.", message: "Said at {time}. Someone answered it.", values: { time: formatTime(item.at) } });
  if (!item.heard) return i18n._({ id: "Said at {time}. Nobody seemed to be there.", message: "Said at {time}. Nobody seemed to be there.", values: { time: formatTime(item.at) } });
  if (item.telling === "update") return i18n._({ id: "Said again at {time} because it changed.", message: "Said again at {time} because it changed.", values: { time: formatTime(item.at) } });
  if (item.telling === "follow_up") return i18n._({ id: "Said again at {time} because nobody answered.", message: "Said again at {time} because nobody answered.", values: { time: formatTime(item.at) } });
  return i18n._({ id: "Said at {time}.", message: "Said at {time}.", values: { time: formatTime(item.at) } });
}

export function RobotToldToday({ deviceId }: { deviceId: string }) {
  const [items, setItems] = useState<ProactiveItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.robotProactive(deviceId).then((answer) => { setItems(answer.items); setError(null); })
    .catch((failure: unknown) => setError(errorLine(failure, i18n._({ id: "Could not load what this robot told you today. Check the connection and try again.", message: "Could not load what this robot told you today. Check the connection and try again." }))));
  useEffect(() => { void load(); }, [deviceId]); // eslint-disable-line react-hooks/exhaustive-deps
  async function stop(item: ProactiveItem) {
    try { await api.dismissProactive(deviceId, item.fingerprint); await load(); } catch (failure) { setError(errorLine(failure, i18n._({ id: "That did not save. Try again.", message: "That did not save. Try again." }))); }
  }
  // Newest telling per item, so one flood warning is one row however many times it was said.
  const rows = (items ?? []).filter((item, index, all) => all.findIndex((other) => other.fingerprint === item.fingerprint) === index);
  return (
    <div data-testid="robot-told-today">
      <Section heading={i18n._({ id: "What it told you today", message: "What it told you today" })}>
        {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
        {items && rows.length === 0 ? <ItemDescription>{i18n._({ id: "Nothing yet. It has not spoken up on its own today.", message: "Nothing yet. It has not spoken up on its own today." })}</ItemDescription> : null}
        {rows.length > 0 ? (
          <ItemGroup variant="card" aria-label={i18n._({ id: "What this robot told you today", message: "What this robot told you today" })}>
            {rows.map((item) => (
              <Item key={item.fingerprint} size="setting">
                <ItemContent>
                  <ItemTitle>{item.label}</ItemTitle>
                  <ItemDescription>{toldLine(item)}</ItemDescription>
                </ItemContent>
                {item.tier === 1 ? <Badge variant="destructive">{i18n._({ id: "Safety", message: "Safety" })}</Badge> : null}
                {!item.dismissed ? <Button variant="ghost" onClick={() => void stop(item)}>{i18n._({ id: "Do not tell me about this again", message: "Do not tell me about this again" })}</Button> : null}
              </Item>
            ))}
          </ItemGroup>
        ) : null}
      </Section>
    </div>
  );
}
