import { i18n } from "@lingui/core";
import { useEffect, useMemo, useState, useContext } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { List as ListRecord } from "@maipai/spec/gen/ts/list.js";
import { Button } from "@maipai/ui/src/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/ui/alert-dialog";
import { useBreakpoint } from "@maipai/ui/src/hooks/useBreakpoint";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { useHeaderExtra } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderExtraContext";
import { PageHeaderTitle } from "@/shell/pageHeaderTitle";
import { getIcon } from "@maipai/ui/src/icons";
import { api } from "@/lib/api";
import { CreateListSheet } from "./CreateListSheet";
import { RemindersIcon } from "./remindersIcon";
import { ListColumn } from "./ListColumn";
import { ListMain } from "./ListMain";
import type { Aisle } from "./aisles";
import { DeviceSchedulesView } from "./DeviceSchedulesView";
import { TaskSchedulesView } from "./TaskSchedulesView";
import { PriceWatchesView } from "./PriceWatchesView";
import { ErrandsView } from "./ErrandsView";
import { SmartListView, type SmartItem } from "./SmartListView";
import { labelFor, type ListIcon, type ReminderView } from "./reminderTypes";
import { useHubMutation } from "@/lib/useHubMutation";
import { StatusCard } from "@maipai/ui/src/elements/status-card";

const PlusIcon = getIcon("plus");
const LISTS_QUERY_KEY = ["household-lists"];
const COMING_QUERY_KEY = ["household-coming-up"];
const DEVICES_QUERY_KEY = ["house-schedules"];
const TASKS_QUERY_KEY = ["turn-schedules"];

export { RemindersIcon };

function RemindersHeaderAction() {
  return <><Button type="button" variant="ghost" size="icon-lg" className="sm:hidden" aria-label={i18n._({ id: "Create list", message: "Create list" })} onClick={() => window.dispatchEvent(new Event("maipai:reminders-add-list"))}><PlusIcon aria-hidden /></Button></>;
}

function orderLists(input: ListRecord[]): ListRecord[] {
  return input
    .filter((list) => list.kind === "custom" || list.kind === "shopping" || list.kind === "todo")
    .sort((a, b) => {
      if (a.kind === b.kind) return labelFor(a).localeCompare(labelFor(b));
      if (a.kind === "shopping") return -1;
      if (b.kind === "shopping") return 1;
      if (a.kind === "todo") return -1;
      return 1;
    });
}

function sameDay(value: string, today: string): boolean {
  return new Date(value).toDateString() === today;
}

export function RemindersPage() {
  useHeaderExtra(PageHeaderTitle, RemindersHeaderAction);
  const queryClient = useQueryClient();
  const person = useContext(WakeWordPersonContext);
  const isPhone = useBreakpoint().width < 640;
  // A just-added shopping item gets its store section a moment later, so look again while one is waiting.
  const listsQuery = useQuery({ queryKey: LISTS_QUERY_KEY, queryFn: api.lists, refetchInterval: (query) => query.state.data?.some((list) => list.kind === "shopping" && list.items.some((item) => !item.done && !item.aisle && Date.now() - Date.parse(item.created_at) < 60_000)) ? 3000 : false });
  const comingQuery = useQuery({ queryKey: COMING_QUERY_KEY, queryFn: api.comingUp });
  // HOUSE-04: device schedules are adults only for now; a teen or child never asks for them or sees the entry.
  const showDevices = person?.role === "owner" || person?.role === "admin" || person?.role === "adult";
  const devicesQuery = useQuery({ queryKey: DEVICES_QUERY_KEY, queryFn: api.houseSchedules, enabled: showDevices });
  const tasksQuery = useQuery({ queryKey: TASKS_QUERY_KEY, queryFn: api.turnSchedules, enabled: showDevices });
  const action = useHubMutation({ verb: "update reminders", mutationFn: async (perform: () => Promise<unknown>) => { await perform(); return true; }, onSuccess: refresh });
  const lists = useMemo(() => orderLists(listsQuery.data ?? []), [listsQuery.data]);
  const [view, setView] = useState<ReminderView>({ kind: "list", id: "" });
  const [sheetOpen, setSheetOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [phoneShowingList, setPhoneShowingList] = useState(false);
  const selected = view.kind === "list"
    ? lists.find((list) => list.id === view.id) ?? (view.id ? undefined : lists.find((list) => list.kind === "shopping") ?? lists[0])
    : undefined;

  const jobs = useMemo(() => (comingQuery.data ?? [])
    .filter((item) => item.kind === "reminder")
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), [comingQuery.data]);
  const today = new Date().toDateString();
  const todayJobs = jobs.filter((item) => sameDay(item.at, today));
  const dueItems = lists.flatMap((list) => list.items
    .filter((item) => !item.done && item.due_at)
    .map((item) => ({ list, item })));
  const todayItems = dueItems.filter(({ item }) => sameDay(item.due_at!, today));
  const smartItems = useMemo<SmartItem[]>(() => {
    const jobsToShow = view.kind === "today" ? todayJobs : jobs;
    const itemsToShow = view.kind === "today" ? todayItems : dueItems;
    return [
      ...jobsToShow.map((item) => ({ id: item.id, label: i18n._({ id: "Reminder", message: "Reminder" }), text: item.text, at: item.at })),
      ...itemsToShow.map(({ list, item }) => ({ id: item.id, label: labelFor(list), text: item.text, at: item.due_at!, list })),
    ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  }, [dueItems, jobs, todayItems, todayJobs, view.kind]);

  useEffect(() => {
    if (!listsQuery.isFetching && view.kind === "list" && !view.id && lists[0]) {
      setView({ kind: "list", id: lists[0].id });
    }
  }, [lists, listsQuery.isFetching, view]);

  useEffect(() => {
    const open = () => setSheetOpen(true);
    window.addEventListener("maipai:reminders-add-list", open);
    return () => window.removeEventListener("maipai:reminders-add-list", open);
  }, []);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: LISTS_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: COMING_QUERY_KEY }),
    ]);
  }

  function addItem(text: string) {
    if (!selected) return Promise.resolve(undefined);
    return action.run(() => api.addListItem(selected.id, text, selected.kind !== "shopping").then(() => undefined));
  }

  function toggleItem(itemId: string, done: boolean) {
    if (!selected) return Promise.resolve(undefined);
    return action.run(() => api.editListItem(selected.id, itemId, done).then(() => undefined));
  }

  function setAisle(itemId: string, aisle: Aisle) {
    if (!selected) return Promise.resolve(undefined);
    return action.run(() => api.setListItemAisle(selected.id, itemId, aisle).then(() => undefined));
  }

  function clearDone() {
    if (!selected) return Promise.resolve(undefined);
    return action.run(() => api.clearDoneListItems(selected.id).then(() => undefined));
  }

  function createList(title: string, icon: ListIcon) {
    return action.run(async () => { const created = await api.createList({ kind: "custom", scope: "person", title, icon }); setSheetOpen(false); setView({ kind: "list", id: created.id }); setPhoneShowingList(true); return true; });
  }

  function renameList(title: string) {
    if (!selected) return Promise.resolve(undefined);
    return action.run(() => api.updateList(selected.id, { title }).then(() => undefined));
  }

  function changeIcon(icon: ListIcon) {
    if (!selected) return Promise.resolve(undefined);
    return action.run(() => api.updateList(selected.id, { icon }).then(() => undefined));
  }

  function deleteSelected() {
    if (!selected) return;
    void action.run(async () => { await api.deleteList(selected.id); setConfirmDelete(false); setView({ kind: "list", id: "" }); });
  }

  const sharedWithMe = !!selected && selected.scope === "person" && !!person?.id && selected.person !== person.id;
  const canManage = selected?.kind === "custom" && person?.role !== "child" && !sharedWithMe;
  const showColumn = !isPhone || !phoneShowingList;
  const todayCount = todayJobs.length + todayItems.length;
  const scheduledCount = jobs.length + dueItems.length;

  // AUDIT-UI-01: the route (PageHeaderLayout) draws this page's one h1; a second one here made two.
  return <div className="flex h-full min-w-0 flex-col">
    <div className="flex min-h-0 flex-1">
      {showColumn ? <ListColumn
        lists={lists}
        personId={person?.id}
        view={view}
        todayCount={todayCount}
        scheduledCount={scheduledCount}
        deviceCount={showDevices ? devicesQuery.data?.schedules?.length ?? 0 : null}
        taskCount={showDevices ? tasksQuery.data?.tasks?.length ?? 0 : null}
        showPrices={showDevices}
        onCreate={() => setSheetOpen(true)}
        onSelect={(next) => {
          setView(next);
          setPhoneShowingList(true);
        }}
      /> : null}
      {(!isPhone || phoneShowingList) && selected && view.kind === "list" ? <ListMain
        list={selected}
        isPhone={isPhone}
        canManage={canManage}
        sharedWithMe={sharedWithMe}
        share={canManage && person && selected.scope === "person" ? { ownerId: person.id, sharedWith: selected.shared_with ?? [], onSave: (people) => action.run(async () => { await api.shareList(selected.id, people); return true; }) } : undefined}
        onBack={() => setPhoneShowingList(false)}
        onAdd={addItem}
        onToggle={toggleItem}
        onAisle={setAisle}
        onClearDone={clearDone}
        onRename={renameList}
        onChangeIcon={changeIcon}
        onDelete={() => setConfirmDelete(true)}
      /> : null}
      {(!isPhone || phoneShowingList) && view.kind === "devices" ? <DeviceSchedulesView data={devicesQuery.data} onChanged={() => void devicesQuery.refetch()} /> : null}
      {(!isPhone || phoneShowingList) && view.kind === "prices" ? <PriceWatchesView /> : null}
      {(!isPhone || phoneShowingList) && view.kind === "errands" ? <ErrandsView /> : null}
      {(!isPhone || phoneShowingList) && view.kind === "tasks" ? <TaskSchedulesView data={tasksQuery.data} onChanged={() => void tasksQuery.refetch()} presets={showDevices} /> : null}
      {(!isPhone || phoneShowingList) && view.kind !== "list" && view.kind !== "devices" && view.kind !== "tasks" && view.kind !== "prices" && view.kind !== "errands" ? <SmartListView
        view={view}
        items={smartItems}
        onChanged={() => void comingQuery.refetch()}
      /> : null}
    </div>
    <CreateListSheet open={sheetOpen} onOpenChange={setSheetOpen} onCreate={createList} isPhone={isPhone} />
    <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{i18n._({ id: "Delete {name}?", message: "Delete {name}?", values: { name: selected ? labelFor(selected) : i18n._({ id: "list", message: "list" }) } })}</AlertDialogTitle>
          <AlertDialogDescription>{i18n._({ id: "{count, plural, one {Its # item goes too.} other {Its # items go too.}}", message: "{count, plural, one {Its # item goes too.} other {Its # items go too.}}", values: { count: selected?.items.length ?? 0 } })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
          <Button type="button" variant="destructive" disabled={action.busy} onClick={deleteSelected}>{i18n._({ id: "Delete list", message: "Delete list" })}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {listsQuery.isError || comingQuery.isError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Could not load reminders. Check your connection and try again.", message: "Could not load reminders. Check your connection and try again." })} action={{ label: i18n._({ id: "Retry", message: "Retry" }), onSelect: () => { if (listsQuery.isError) void listsQuery.refetch(); if (comingQuery.isError) void comingQuery.refetch(); } }} /> : null}
  </div>;
}
