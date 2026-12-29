import { i18n } from "@lingui/core";
import { useState, type FormEvent } from "react";
import type { List as ListRecord } from "@maipai/spec/gen/ts/list.js";
import { Button } from "@maipai/ui/src/ui/button";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Input } from "@maipai/ui/src/ui/input";
import { getIcon } from "@maipai/ui/src/icons";
import { dueLabel, labelFor } from "./reminderTypes";
import { ListMenu } from "./ListMenu";
import type { ListIcon } from "./reminderTypes";
import { formatDate } from "@/lib/format";

export function ListMain({ list, isPhone, canManage, sharedWithMe, onBack, onAdd, onToggle, onClearDone, onRename, onChangeIcon, onDelete, share }: {
  list: ListRecord;
  isPhone: boolean;
  canManage: boolean;
  /** Someone else's list shared with this person: add, tick and edit only. */
  sharedWithMe: boolean;
  share?: Parameters<typeof ListMenu>[0]["share"];
  onBack: () => void;
  onAdd: (text: string) => Promise<boolean | undefined>;
  onToggle: (itemId: string, done: boolean) => Promise<unknown>;
  onClearDone: () => Promise<unknown>;
  onRename: (title: string) => Promise<unknown>;
  onChangeIcon: (icon: ListIcon) => Promise<unknown>;
  onDelete: () => void;
}) {
  const [text, setText] = useState("");
  const [showDone, setShowDone] = useState(false);
  const openItems = list.items.filter((item) => !item.done);
  const doneItems = list.items.filter((item) => item.done);
  const EmptyIcon = getIcon("sparkles");
  const tagline = sharedWithMe ? i18n._({ id: "Shared with you", message: "Shared with you" }) : list.kind === "shopping" ? i18n._({ id: "A few things to pick up", message: "A few things to pick up" }) : list.kind === "todo" ? i18n._({ id: "What needs doing", message: "What needs doing" }) : i18n._({ id: "Your own list", message: "Your own list" });
  const date = formatDate(new Date(), { weekday: "long", month: "long", day: "numeric" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    setText("");
    const saved = await onAdd(value);
    if (!saved) setText(value);
  }

  return <section className="flex min-h-0 min-w-0 flex-1 flex-col">
    <header className="grid grid-cols-[1fr_auto] items-end gap-3 border-b px-4 py-4">
      <div>
        <p className="m-0 text-base font-medium tracking-wider text-muted-foreground">{i18n._({ id: "YOUR LIST", message: "YOUR LIST" })}</p>
        <h1 className="m-0 text-title">{labelFor(list)}</h1>
        <p className="m-0 text-muted-foreground">{tagline}</p>
      </div>
      {/* One cell for the date and the buttons: as separate grid children they wrapped under the title, centered. */}
      <div data-list-actions="true" className="flex flex-col items-end gap-1">
        <p className="m-0 text-sm text-muted-foreground">{date}</p>
        <div className="flex items-center gap-1">
          {isPhone ? <Button variant="ghost" onClick={onBack}>{i18n._({ id: "Lists", message: "Lists" })}</Button> : null}
          {canManage ? <ListMenu title={list.title} onRename={onRename} onChangeIcon={onChangeIcon} onDelete={onDelete} share={share} /> : null}
        </div>
      </div>
    </header>
    <section className="min-h-0 flex-1 overflow-y-auto px-4" aria-label={labelFor(list)}>
      {openItems.length === 0 && doneItems.length === 0 ? <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
        <span className="rounded-2xl bg-primary/10 p-5"><EmptyIcon aria-hidden className="size-9 text-primary" /></span>
        <EmptyState icon="inbox" text={i18n._({ id: "Nothing on the list yet", message: "Nothing on the list yet" })} />
        <p className="m-0 text-muted-foreground">{i18n._({ id: "Add the first thing and we'll keep it here for you.", message: "Add the first thing and we'll keep it here for you." })}</p>
      </div> : <ul className="m-0 list-none p-0">
        {openItems.map((item) => <li key={item.id} className="flex min-h-12 items-center gap-3 py-3">
          <Checkbox checked={false} onCheckedChange={(checked) => void onToggle(item.id, checked === true)} aria-label={item.text} />
          <span className="flex-1">{item.text}</span>
          {item.due_at ? <span data-due-chip="true" className="text-supporting text-muted-foreground">{dueLabel(item.due_at)}</span> : null}
        </li>)}
      </ul>}
      {doneItems.length ? <>
        <Button variant="ghost" onClick={() => setShowDone((value) => !value)} aria-expanded={showDone}>{showDone ? i18n._({ id: "Hide done", message: "Hide done" }) : i18n._({ id: "Done ({count})", message: "Done ({count})", values: { count: doneItems.length } })}</Button>
        {showDone ? <ul className="m-0 list-none p-0">{doneItems.map((item) => <li key={item.id} data-done="true" className="flex min-h-12 items-center gap-3 border-b py-2 text-muted-foreground">
          <Checkbox checked onCheckedChange={(checked) => void onToggle(item.id, checked === true)} aria-label={item.text} />
          <span className="line-through">{item.text}</span>
        </li>)}</ul> : null}
        {sharedWithMe ? null : <Button variant="ghost" onClick={() => void onClearDone()}>{i18n._({ id: "Clear done", message: "Clear done" })}</Button>}
      </> : null}
    </section>
    <form className="mt-auto flex items-center gap-2 p-4" onSubmit={(event) => void submit(event)}>
      <Input shape="pill" fill="surface" aria-label={i18n._({ id: "Add an item", message: "Add an item" })} placeholder={i18n._({ id: "Add an item", message: "Add an item" })} value={text} onChange={(event) => setText(event.target.value)} />
      <Button type="submit" variant="inverse" shape="pill" size="control" disabled={!text.trim()}>{i18n._({ id: "Add", message: "Add" })}</Button>
    </form>
  </section>;
}
