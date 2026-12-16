import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { api, type PriceWatch } from "@/lib/api";
import { useHubMutation } from "@/lib/useHubMutation";
import { formatDate } from "@/lib/format";

export const PRICE_WATCHES_QUERY_KEY = ["price-watches"];

const money = (watch: PriceWatch, value: number) => (watch.currency ? `${watch.currency} ${value}` : String(value));
const stateLabel = (watch: PriceWatch) => ({
  confirming: i18n._({ id: "Check the price", message: "Check the price" }),
  watching: i18n._({ id: "Watching", message: "Watching" }),
  reached: i18n._({ id: "At your price", message: "At your price" }),
  stuck: i18n._({ id: "Stopped", message: "Stopped" }),
})[watch.status];

/** PRICEWATCH-01: a page and a number. The first price read is shown for the person to accept before anything is compared. */
export function PriceWatchesView() {
  const query = useQuery({ queryKey: PRICE_WATCHES_QUERY_KEY, queryFn: api.priceWatches });
  const [url, setUrl] = useState("");
  const [below, setBelow] = useState("");
  const [label, setLabel] = useState("");
  const done = () => void query.refetch();
  const create = useHubMutation({
    verb: "watch that price",
    mutationFn: () => api.createPriceWatch({ url: url.trim(), below: Number(below), ...(label.trim() ? { label: label.trim() } : {}) }),
    onSuccess: () => { setUrl(""); setBelow(""); setLabel(""); done(); },
  });
  const confirm = useHubMutation({ verb: "start watching", mutationFn: (id: string) => api.confirmPriceWatch(id), onSuccess: done });
  const remove = useHubMutation({ verb: "remove the watch", mutationFn: (id: string) => api.removePriceWatch(id), onSuccess: done });
  const rows = query.data ?? [];
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <header className="border-b px-4 py-4">
      <p className="m-0 text-caption tracking-wider text-muted-foreground">{i18n._({ id: "SMART LIST", message: "SMART LIST" })}</p>
      <h1 className="m-0 text-title">{i18n._({ id: "Prices", message: "Prices" })}</h1>
    </header>
    <form className="grid gap-3 border-b p-4" onSubmit={(event) => { event.preventDefault(); if (url.trim() && Number(below) > 0) void create.run(undefined); }}>
      <label className="grid gap-1"><span>{i18n._({ id: "Page address", message: "Page address" })}</span><Input type="url" required pattern="https://.*" value={url} placeholder="https://example.com/kettle" onChange={(event) => setUrl(event.target.value)} /></label>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1"><span>{i18n._({ id: "Tell me at or below", message: "Tell me at or below" })}</span><Input type="number" required min="0.01" step="0.01" value={below} onChange={(event) => setBelow(event.target.value)} /></label>
        <label className="grid min-w-0 flex-1 gap-1"><span>{i18n._({ id: "Name (optional)", message: "Name (optional)" })}</span><Input value={label} maxLength={120} onChange={(event) => setLabel(event.target.value)} /></label>
      </div>
      <div><Button type="submit" disabled={create.busy || !url.trim() || !(Number(below) > 0)}>{i18n._({ id: "Watch price", message: "Watch price" })}</Button></div>
    </form>
    <ul className="m-0 list-none p-4">
      {query.data && rows.length === 0 ? <li className="py-3 text-muted-foreground">{i18n._({ id: "No prices being watched.", message: "No prices being watched." })}</li> : null}
      {rows.map((watch) => {
        const name = watch.label ?? new URL(watch.url).hostname;
        return <li key={watch.id} className="flex flex-col gap-3 border-b py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="m-0 break-words">{name}</p>
            <p className="m-0 text-caption text-muted-foreground">
              {watch.price === null ? i18n._({ id: "No price read yet", message: "No price read yet" }) : i18n._({ id: "Read {price}", message: "Read {price}", values: { price: money(watch, watch.price) } })}
              {" · "}{i18n._({ id: "waiting for {price}", message: "waiting for {price}", values: { price: money(watch, watch.below) } })}
              {watch.checked_at ? ` · ${formatDate(watch.checked_at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : ""}
            </p>
            {watch.error ? <p className="m-0 text-caption text-muted-foreground">{i18n._({ id: "The page gave no price Home can read. Open it and check the address.", message: "The page gave no price Home can read. Open it and check the address." })}</p> : null}
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={watch.status === "stuck" ? "outline" : "secondary"}>{stateLabel(watch)}</Badge>
            {watch.status === "confirming" && watch.price !== null ? <Button disabled={confirm.busy} onClick={() => void confirm.run(watch.id)}>{i18n._({ id: "That's the price", message: "That's the price" })}</Button> : null}
            <Button variant="outline" disabled={remove.busy} aria-label={i18n._({ id: "Remove watch: {what}", message: "Remove watch: {what}", values: { what: name } })} onClick={() => void remove.run(watch.id)}>{i18n._({ id: "Remove", message: "Remove" })}</Button>
          </div>
        </li>;
      })}
    </ul>
  </section>;
}
