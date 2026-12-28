// MONEY-02: the person's own monthly budgets, added and edited with a plain form. Everything stays on the hub.
import { useState, type FormEvent } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, ApiError, type MoneyBudget } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { useHubMutation } from "@/lib/useHubMutation";

const money = (value: number, currency: string): string => formatNumber(value, { style: "currency", currency });

function BudgetForm({ budget, busy, onSave, onCancel }: { budget?: MoneyBudget; busy: boolean; onSave: (body: { category: string; amount: number }) => Promise<boolean>; onCancel?: () => void }) {
  const [category, setCategory] = useState(budget?.category ?? "");
  const [amount, setAmount] = useState(budget ? String(budget.amount) : "");
  const key = budget?.id ?? "new";
  const value = Number(amount);
  const ready = category.trim() !== "" && Number.isFinite(value) && value >= 0.01;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    if (await onSave({ category: category.trim(), amount: value }) && !budget) { setCategory(""); setAmount(""); }
  };
  return <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => void submit(event)}>
    <div className="flex flex-col gap-1"><Label htmlFor={`budget-name-${key}`}>{i18n._({ id: "Category", message: "Category" })}</Label><Input id={`budget-name-${key}`} value={category} maxLength={40} onChange={(event) => setCategory(event.target.value)} /></div>
    <div className="flex flex-col gap-1"><Label htmlFor={`budget-limit-${key}`}>{i18n._({ id: "Monthly limit", message: "Monthly limit" })}</Label><Input id={`budget-limit-${key}`} type="number" inputMode="decimal" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} /></div>
    <Button type="submit" disabled={!ready || busy}>{budget ? i18n._({ id: "Save", message: "Save" }) : i18n._({ id: "Add budget", message: "Add budget" })}</Button>
    {onCancel ? <Button type="button" variant="outline" onClick={onCancel}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button> : null}
  </form>;
}

export function MoneyPage() {
  const client = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const query = useQuery({ queryKey: ["money-budgets"], queryFn: api.moneyBudgets, retry: false });
  const refresh = () => client.invalidateQueries({ queryKey: ["money-budgets"] });
  const add = useHubMutation({ verb: "add the budget", mutationFn: api.addMoneyBudget, onSuccess: refresh });
  const save = useHubMutation({ verb: "save the budget", mutationFn: api.saveMoneyBudget, onSuccess: refresh });
  const refused = query.error instanceof ApiError && query.error.status === 403;
  const rows = Array.isArray(query.data) ? query.data : undefined;
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <header className="border-b px-4 py-4"><h1 className="m-0 text-title">{i18n._({ id: "Money", message: "Money" })}</h1></header>
    {query.isPending ? <p className="m-0 p-4 text-muted-foreground" role="status">{i18n._({ id: "Loading your budgets.", message: "Loading your budgets." })}</p> : null}
    {refused ? <p className="m-0 p-4">{i18n._({ id: "Budgets are not turned on for you. They are for adults, after an admin turns them on in Settings.", message: "Budgets are not turned on for you. They are for adults, after an admin turns them on in Settings." })}</p> : null}
    {query.isError && !refused ? <div className="p-4"><StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Could not load your budgets. Check your connection and try again.", message: "Could not load your budgets. Check your connection and try again." })} action={{ label: i18n._({ id: "Retry", message: "Retry" }), onSelect: () => void query.refetch() }} /></div> : null}
    {rows ? <div className="flex flex-col gap-4 p-4">
      <BudgetForm busy={add.busy} onSave={async (body) => (await add.run(body)) !== undefined} />
      {rows.length === 0 ? <p className="m-0 text-muted-foreground">{i18n._({ id: "No budgets yet. Add one above.", message: "No budgets yet. Add one above." })}</p> : null}
      <ul className="m-0 list-none p-0">{rows.map((row) => <li key={row.id} className="border-b py-3">
        {editing === row.id
          ? <BudgetForm budget={row} busy={save.busy} onCancel={() => setEditing(null)} onSave={async (body) => { const saved = (await save.run({ id: row.id, ...body })) !== undefined; if (saved) setEditing(null); return saved; }} />
          : <div className="flex flex-wrap items-center justify-between gap-3">
            <div><p className="m-0">{row.category}</p><p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "{spent} of {limit} spent this month", message: "{spent} of {limit} spent this month", values: { spent: money(row.spent, row.currency), limit: money(row.amount, row.currency) } })}</p></div>
            <Button variant="outline" aria-label={i18n._({ id: "Edit budget: {name}", message: "Edit budget: {name}", values: { name: row.category } })} onClick={() => setEditing(row.id)}>{i18n._({ id: "Edit", message: "Edit" })}</Button>
          </div>}
      </li>)}</ul>
    </div> : null}
  </section>;
}
