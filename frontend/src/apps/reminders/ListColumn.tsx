import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { getIcon } from "@maipai/ui/src/icons";
import type { List as ListRecord } from "@maipai/spec/gen/ts/list.js";
import type { ReminderView } from "./reminderTypes";
import { iconFor, itemCount, labelFor } from "./reminderTypes";

const PlusIcon = getIcon("plus");
const TodayIcon = getIcon("calendar");
const ScheduledIcon = getIcon("clock");
const DevicesIcon = getIcon("cpu");

type Props = {
  lists: ListRecord[];
  /** The signed-in person, to set apart the lists others shared with them. */
  personId?: string;
  view: ReminderView;
  todayCount: number;
  scheduledCount: number;
  /** Adults only: the HOUSE-04 schedule verdict keeps teens and children out for now. */
  deviceCount: number | null;
  /** Adults only: price watches. */
  showPrices?: boolean;
  /** Adults only: the person's own scheduled tasks; null hides the entry. */
  taskCount: number | null;
  onCreate: () => void;
  onSelect: (view: ReminderView) => void;
};

export function ListColumn({ lists, personId, view, todayCount, scheduledCount, deviceCount, taskCount, showPrices, onCreate, onSelect }: Props) {
  const sharedWithMe = (list: ListRecord) => list.scope === "person" && !!personId && list.person !== personId;
  const own = lists.filter((list) => !sharedWithMe(list));
  const shared = lists.filter(sharedWithMe);
  function listButton(list: ListRecord, index: number) {
    const name = iconFor(list);
    const Icon = getIcon(name === "cart" ? "box" : name === "sparkle" ? "sparkles" : name);
    const active = view.kind === "list" && view.id === list.id;
    const token = (index % 5) + 1;
    return <Button key={list.id} variant={active ? "secondary" : "ghost"} onClick={() => onSelect({ kind: "list", id: list.id })}>
      <span className={`flex size-9 items-center justify-center rounded-md bg-chart-${token}/15 text-chart-${token}`}>
        <Icon aria-hidden className="size-5" />
      </span>
      <span className="flex-1 text-left">{labelFor(list)}</span>
      {itemCount(list) > 0 ? <span className="text-muted-foreground">{itemCount(list)}</span> : null}
    </Button>;
  }

  return <aside className="flex w-full shrink-0 flex-col border-r p-3 sm:w-72" aria-label={i18n._({ id: "Reminder lists", message: "Reminder lists" })}>
    <div className="flex items-center justify-between px-3 py-2">
      <h2 className="text-lg font-semibold">{i18n._({ id: "Lists", message: "Lists" })}</h2>
      <Button type="button" variant="ghost" size="icon" className="max-sm:hidden" aria-label={i18n._({ id: "Create list", message: "Create list" })} onClick={onCreate}><PlusIcon aria-hidden /></Button>
    </div>
    <div className="grid gap-1">
      <Button variant={view.kind === "today" ? "secondary" : "ghost"} onClick={() => onSelect({ kind: "today" })}>
        <TodayIcon aria-hidden /><span className="flex-1 text-left">{i18n._({ id: "Today", message: "Today" })}</span>{todayCount > 0 ? <span className="text-muted-foreground">{todayCount}</span> : null}
      </Button>
      <Button variant={view.kind === "scheduled" ? "secondary" : "ghost"} onClick={() => onSelect({ kind: "scheduled" })}>
        <ScheduledIcon aria-hidden /><span className="flex-1 text-left">{i18n._({ id: "Scheduled", message: "Scheduled" })}</span>{scheduledCount > 0 ? <span className="text-muted-foreground">{scheduledCount}</span> : null}
      </Button>
      {deviceCount !== null ? <Button variant={view.kind === "devices" ? "secondary" : "ghost"} onClick={() => onSelect({ kind: "devices" })}>
        <DevicesIcon aria-hidden /><span className="flex-1 text-left">{i18n._({ id: "Device schedules", message: "Device schedules" })}</span>{deviceCount > 0 ? <span className="text-muted-foreground">{deviceCount}</span> : null}
      </Button> : null}
      {taskCount !== null ? <Button variant={view.kind === "tasks" ? "secondary" : "ghost"} onClick={() => onSelect({ kind: "tasks" })}>
        <ScheduledIcon aria-hidden /><span className="flex-1 text-left">{i18n._({ id: "Tasks", message: "Tasks" })}</span>{taskCount > 0 ? <span className="text-muted-foreground">{taskCount}</span> : null}
      </Button> : null}
      {showPrices ? <Button variant={view.kind === "prices" ? "secondary" : "ghost"} onClick={() => onSelect({ kind: "prices" })}>
        <ScheduledIcon aria-hidden /><span className="flex-1 text-left">{i18n._({ id: "Prices", message: "Prices" })}</span>
      </Button> : null}
      {showPrices ? <Button variant={view.kind === "errands" ? "secondary" : "ghost"} onClick={() => onSelect({ kind: "errands" })}>
        <ScheduledIcon aria-hidden /><span className="flex-1 text-left">{i18n._({ id: "Errands", message: "Errands" })}</span>
      </Button> : null}
      <hr className="my-2" />
      {own.map(listButton)}
      {shared.length ? <>
        <h3 className="m-0 px-3 pt-3 text-supporting text-muted-foreground">{i18n._({ id: "Shared with me", message: "Shared with me" })}</h3>
        {shared.map((list, index) => listButton(list, own.length + index))}
      </> : null}
    </div>
    <p className="mt-auto border-t px-2 pt-4 text-sm text-muted-foreground">{i18n._({ id: "Keep the little things somewhere safe, so you can stay with the moment.", message: "Keep the little things somewhere safe, so you can stay with the moment." })}</p>
  </aside>;
}
