// CODE-UX-02: a short list at the foot of the sidebar of the computers a person may code on, each with its state. With the hub alone there is nothing to say.
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@maipai/ui/src/ui/collapsible";
import { useCodeComputers, type CodeComputer } from "@/apps/code/codeComputers";

const words = (state: "online" | "offline") => (state === "online" ? i18n._({ id: "Online", message: "Online" }) : i18n._({ id: "Offline", message: "Offline" }));

function Rows({ computers }: { computers: readonly CodeComputer[] }) {
  return computers.map((computer) => (
    <span key={computer.environmentId} data-slot="sidebar-computer" data-state={computer.state ?? undefined} className="flex min-w-0 items-center justify-between gap-2">
      <span className="min-w-0 truncate">{computer.name}</span>
      {computer.state ? <span className="shrink-0 text-muted-foreground">{words(computer.state)}</span> : null}
    </span>
  ));
}

/** `compact` is the phone sheet, where the chats need the room: one line, and the rows open under it. */
export function SidebarComputers({ codingOn, compact = false }: { codingOn: boolean; compact?: boolean }) {
  const computers = useCodeComputers(codingOn);
  if (!computers || computers.length < 2) return null;
  const label = i18n._({ id: "Computers", message: "Computers" });
  // A count is said only when the hub has said every state.
  const summary = computers.every((c) => c.state)
    ? i18n._({ id: "Computers: {online} of {total} online", message: "Computers: {online} of {total} online", values: { online: computers.filter((c) => c.state === "online").length, total: computers.length } })
    : label;
  return (
    <div data-slot="sidebar-computers" role="group" aria-label={label} className={compact ? "flex flex-col gap-1 py-1 text-supporting" : "flex flex-col gap-1 px-2 py-1 text-supporting"}>
      {compact ? (
        <Collapsible>
          <CollapsibleTrigger asChild><Button type="button" variant="ghost" size="sm">{summary}</Button></CollapsibleTrigger>
          <CollapsibleContent><div className="flex flex-col gap-1 pt-1"><Rows computers={computers} /></div></CollapsibleContent>
        </Collapsible>
      ) : (
        <>
          <span className="font-medium text-muted-foreground">{label}</span>
          <Rows computers={computers} />
        </>
      )}
    </div>
  );
}
