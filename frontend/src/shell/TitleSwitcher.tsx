// The phone chat header's title switcher: tapping the title opens a bottom sheet of recent chats (the same rows the chat list draws, Needs you
// first, about eight) with "All chats" at the end, which opens the full list. Rows come from the sidebar's own row builder, never a copy.
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { getIcon } from "@maipai/ui/src/icons";
import type { ThreadListRowInfo } from "@maipai/ui/src/elements/thread-list.aui";

export interface SwitcherItem { id: string; title: string; icon: string; line?: string | undefined; needsYou?: boolean | undefined }
export interface SwitcherData { items: readonly SwitcherItem[]; onSelect: (id: string) => void }

const MAX_RECENT = 8;

/** The newest chats as switcher rows: sub-sessions left out, Needs you first, then the list's own order. */
export function recentSwitcherItems(
  state: { threadIds: readonly string[]; threadItems: Readonly<Record<string, { title?: string | undefined } | undefined>> },
  rows: Readonly<Record<string, ThreadListRowInfo>>,
  max: number = MAX_RECENT,
): SwitcherItem[] {
  const all = state.threadIds.filter((id) => !rows[id]?.parentId).map((id): SwitcherItem => {
    const row = rows[id];
    return { id, title: state.threadItems[id]?.title || i18n._({ id: "New Chat", message: "New Chat" }), icon: row?.icon ?? "message-circle", line: row?.line, needsYou: row?.badge === "needs_you" || row?.attention === true };
  });
  return [...all.filter((i) => i.needsYou), ...all.filter((i) => !i.needsYou)].slice(0, max);
}

function Glyph({ name }: { name: string }) {
  const Icon = getIcon(name as Parameters<typeof getIcon>[0]);
  return <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
}

/** The recent-chat rows and the All chats row, drawn inside the header's own bottom sheet. */
export function TitleSwitcher({ data, onPick, onAll }: { data: SwitcherData | undefined; onPick: () => void; onAll?: (() => void) | undefined }) {
  const items = data?.items ?? [];
  return (
    <div className="flex flex-col gap-1 px-2 pb-4">
      {items.map((item) => (
        <Button key={item.id} type="button" variant="ghost" height="auto" align="start" onClick={() => { data?.onSelect(item.id); onPick(); }}>
          <Glyph name={item.icon} />
          <span className="flex min-w-0 flex-1 flex-col text-start">
            <span className="truncate">{item.title}</span>
            {item.line ? <span className="truncate text-supporting text-muted-foreground">{item.line}</span> : null}
          </span>
          {item.needsYou ? <span className="shrink-0 text-supporting text-accent-foreground">{i18n._({ id: "Needs you", message: "Needs you" })}</span> : null}
        </Button>
      ))}
      {onAll ? <Button type="button" variant="ghost" align="start" onClick={() => { onPick(); onAll(); }}>{i18n._({ id: "All chats", message: "All chats" })}</Button> : null}
    </div>
  );
}
