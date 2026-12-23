import { i18n } from "@lingui/core";
import { useContext, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { Button } from "@maipai/ui/src/ui/button";
import { api } from "@/lib/api";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { leadIcon } from "@/shell/activityRows";

// HOUSEHOLD-APPROVALS-01: an adult decides what another person asked for. One read of the pending approvals list, one card per ask that
// is not the viewer's own, and the two decisions the hub accepts. A child never sees these cards and never reads the list.

/** The roles an ask is worth showing: the ones who can decide it. */
const DECIDING_ROLES = new Set(["owner", "admin", "adult"]);

export function HouseholdApprovals() {
  const person = useContext(WakeWordPersonContext);
  const client = useQueryClient();
  const [failure, setFailure] = useState<{ id: string; line: string } | null>(null);
  const approvals = useQuery({ queryKey: ["household-approvals"], queryFn: api.pendingApprovals, enabled: !!person && DECIDING_ROLES.has(person.role), retry: false });
  if (!person || !DECIDING_ROLES.has(person.role)) return null;
  const rows = (Array.isArray(approvals.data) ? approvals.data : []).filter((row) => row.personId !== person.id);
  if (!rows.length) return null;

  async function decide(id: string, decision: "approve" | "deny") {
    setFailure(null);
    try {
      await api.decideApproval(id, decision);
      void client.invalidateQueries({ queryKey: ["household-approvals"] });
    } catch {
      setFailure({ id, line: i18n._({ id: "The answer did not reach Home. Try again.", message: "The answer did not reach Home. Try again." }) });
    }
  }

  return (
    <section aria-label={i18n._({ id: "From your household", message: "From your household" })} className="flex flex-col gap-2">
      <h2 className="text-supporting font-semibold text-muted-foreground">{i18n._({ id: "From your household", message: "From your household" })}</h2>
      {rows.map((row) => (
        <div key={row.id} className="flex flex-col gap-2">
          <StatusCard
            kind="waiting"
            stateWord={i18n._({ id: "Waiting", message: "Waiting" })}
            title={i18n._({ id: "{name} wants to {summary}", message: "{name} wants to {summary}", values: { name: row.askedBy, summary: row.summary } })}
            line={row.waited}
            icon={leadIcon("waiting")}
          />
          {failure?.id === row.id ? (
            <StatusCard kind="problem" stateWord={i18n._({ id: "Could not finish", message: "Could not finish" })} title={i18n._({ id: "The answer was not saved", message: "The answer was not saved" })} line={failure.line} icon={leadIcon("failed")} />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" shape="pill" onClick={() => void decide(row.id, "approve")}>{i18n._({ id: "Approve", message: "Approve" })}</Button>
            <Button type="button" size="sm" shape="pill" variant="outline" onClick={() => void decide(row.id, "deny")}>{i18n._({ id: "Deny", message: "Deny" })}</Button>
          </div>
        </div>
      ))}
    </section>
  );
}