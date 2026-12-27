import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Section } from "@maipai/ui/src/primitives/Section";
import { DestructiveConfirm } from "@maipai/ui/src/primitives/DestructiveConfirm";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, type LearnedFact } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

/** The person's own learned facts and guesses (lib/learning/toldFacts.ts holds who may see and change them). Guesses wait last. */
export function useLearnedFacts(personId: string): { facts: LearnedFact[] } {
  const query = useQuery({ queryKey: ["learned-facts", personId], queryFn: () => api.learnedFacts(personId) });
  const all = [...(query.data?.facts ?? []), ...(query.data?.guesses ?? [])];
  return { facts: all.filter((f) => f.status !== "expired") };
}

export function LearnedFacts({ personId }: { personId: string }) {
  const queryClient = useQueryClient();
  const { facts } = useLearnedFacts(personId);
  const [editing, setEditing] = useState<{ id: string; draft: string } | null>(null);
  const [forgetting, setForgetting] = useState<LearnedFact | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(run: () => Promise<unknown>, failed: string) {
    setBusy(true);
    setError(null);
    try {
      await run();
      setEditing(null);
      setForgetting(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["learned-facts", personId] }),
        queryClient.invalidateQueries({ queryKey: ["memory-list"] }),
      ]);
    } catch (err) {
      setError(errorLine(err, failed));
    } finally {
      setBusy(false);
    }
  }
  const save = (id: string, draft: string) => change(() => api.editLearnedFact(id, draft), i18n._({ id: "Could not save that change. Check your connection and try again.", message: "Could not save that change. Check your connection and try again." }));

  if (facts.length === 0 && !error) return null;
  return (
    <Section heading={i18n._({ id: "Learned about you ({count})", message: "Learned about you ({count})", values: { count: facts.length } })}>
      <div className="flex flex-col gap-3">
        <p className="text-supporting text-muted-foreground">{i18n._({ id: "Only you can read these. Accept what is right, fix what is not, or forget it.", message: "Only you can read these. Accept what is right, fix what is not, or forget it." })}</p>
        {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
        {forgetting ? (
          <DestructiveConfirm
            message={i18n._({ id: "Forget \"{text}\"?", message: "Forget \"{text}\"?", values: { text: forgetting.text } })}
            detail={i18n._({ id: "This cannot be undone.", message: "This cannot be undone." })}
            confirmLabel={i18n._({ id: "Yes, forget it", message: "Yes, forget it" })}
            busyLabel={i18n._({ id: "Forgetting…", message: "Forgetting…" })}
            busy={busy}
            onConfirm={() => void change(() => api.forgetLearnedFact(forgetting.id), i18n._({ id: "Could not forget that. Check your connection and try again.", message: "Could not forget that. Check your connection and try again." }))}
            onCancel={() => setForgetting(null)}
          />
        ) : null}
        {facts.map((fact) => (
          <div key={fact.id} className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-2">
            {editing?.id === fact.id ? (
              <form className="flex w-full flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (editing.draft.trim()) void save(fact.id, editing.draft.trim()); }}>
                <div className="min-w-0 flex-1">
                  <Input maxLength={500} aria-label={i18n._({ id: "Edit learned fact", message: "Edit learned fact" })} value={editing.draft} onChange={(e) => setEditing({ id: fact.id, draft: e.target.value })} />
                </div>
                <Button size="row" type="submit" disabled={busy || !editing.draft.trim()}>{i18n._({ id: "Save", message: "Save" })}</Button>
                <Button size="row" type="button" variant="ghost" onClick={() => setEditing(null)}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
              </form>
            ) : (
              <>
                <div className="flex min-w-0 flex-col">
                  <span>{fact.text}</span>
                  <span className="text-supporting text-muted-foreground">{fact.guess ? i18n._({ id: "A guess · {source}", message: "A guess · {source}", values: { source: fact.source } }) : fact.source}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {fact.status !== "confirmed" ? (
                    <Button size="row" variant="secondary" disabled={busy} aria-label={i18n._({ id: "Accept \"{text}\"", message: "Accept \"{text}\"", values: { text: fact.text } })} onClick={() => void change(() => api.confirmLearnedFact(fact.id), i18n._({ id: "Could not accept that. Check that learning is on in Settings, then try again.", message: "Could not accept that. Check that learning is on in Settings, then try again." }))}>
                      {i18n._({ id: "Accept", message: "Accept" })}
                    </Button>
                  ) : null}
                  <Button size="row" variant="ghost" disabled={busy} aria-label={i18n._({ id: "Edit \"{text}\"", message: "Edit \"{text}\"", values: { text: fact.text } })} onClick={() => setEditing({ id: fact.id, draft: fact.text })}>
                    {i18n._({ id: "Edit", message: "Edit" })}
                  </Button>
                  <Button size="row" variant="ghost" disabled={busy} aria-label={i18n._({ id: "Forget \"{text}\"", message: "Forget \"{text}\"", values: { text: fact.text } })} onClick={() => setForgetting(fact)}>
                    {i18n._({ id: "Forget", message: "Forget" })}
                  </Button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </Section>
  );
}
