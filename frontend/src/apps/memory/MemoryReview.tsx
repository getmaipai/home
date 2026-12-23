import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, type MemoryReviewItem } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

/** MEM-03: the risky facts the hub did not save quietly (a guess, health, money, someone else, a child) wait here for the person.
 * The list is the person's own; it shows nothing when nothing waits. */
function reasonLabel(reason: MemoryReviewItem["reason"]): string {
  switch (reason) {
    case "about_other": return i18n._({ id: "About someone else", message: "About someone else" });
    case "child": return i18n._({ id: "About a child", message: "About a child" });
    case "health": return i18n._({ id: "Health", message: "Health" });
    case "money": return i18n._({ id: "Money", message: "Money" });
    default: return i18n._({ id: "I guessed this", message: "I guessed this" });
  }
}

export function MemoryReview() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["memory-review"], queryFn: () => api.memoryReview() });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const items = query.data?.items ?? [];

  async function decide(id: string, accept: boolean) {
    setBusyId(id);
    setError(null);
    try {
      await (accept ? api.acceptMemoryReview(id) : api.discardMemoryReview(id));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["memory-review"] }),
        ...(accept ? [queryClient.invalidateQueries({ queryKey: ["memory-list"] })] : []),
      ]);
    } catch (err) {
      setError(errorLine(err, accept
        ? i18n._({ id: "Could not save that memory. Check your connection and try again.", message: "Could not save that memory. Check your connection and try again." })
        : i18n._({ id: "Could not discard that memory. Check your connection and try again.", message: "Could not discard that memory. Check your connection and try again." })));
    } finally {
      setBusyId(null);
    }
  }

  if (items.length === 0 && !error) return null;
  return (
    <Section heading={i18n._({ id: "Review ({count})", message: "Review ({count})", values: { count: items.length } })}>
      <div className="flex flex-col gap-3">
        <p className="text-supporting text-muted-foreground">{i18n._({ id: "These were not saved yet. Keep the ones that are right; the rest are dropped after 30 days.", message: "These were not saved yet. Keep the ones that are right; the rest are dropped after 30 days." })}</p>
        {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
        {items.map((item) => (
          <div key={item.id} className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-col">
              <span>{item.text}</span>
              <span className="text-supporting text-muted-foreground">{i18n._({ id: "You said: \"{quote}\"", message: "You said: \"{quote}\"", values: { quote: item.evidence } })}</span>
              <span className="text-supporting text-muted-foreground">{reasonLabel(item.reason)}{item.replaces ? i18n._({ id: " · Replaces an earlier fact", message: " · Replaces an earlier fact" }) : ""}</span>
            </div>
            <div className="flex items-center gap-1">
              <Button size="row" variant="secondary" disabled={busyId === item.id} aria-label={i18n._({ id: "Accept \"{text}\"", message: "Accept \"{text}\"", values: { text: item.text } })} onClick={() => void decide(item.id, true)}>
                {i18n._({ id: "Accept", message: "Accept" })}
              </Button>
              <Button size="row" variant="ghost" disabled={busyId === item.id} aria-label={i18n._({ id: "Discard \"{text}\"", message: "Discard \"{text}\"", values: { text: item.text } })} onClick={() => void decide(item.id, false)}>
                {i18n._({ id: "Discard", message: "Discard" })}
              </Button>
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}
