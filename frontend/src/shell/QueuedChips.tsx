import { i18n } from "@lingui/core";
import { getIcon } from "@maipai/ui/src/icons";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { Button } from "@maipai/ui/src/ui/button";
import { queuedWords } from "@/apps/code/codeTranscript";
import { splitPastes } from "@/apps/chat/longPaste";

export type QueuedChip = { id: string; text: string };

const MAX_VISIBLE = 3;
const X = getIcon("x");
const More = getIcon("ellipsis");

/** Q1-QUEUEDCHIP: messages sent while the worker is busy, as quiet chips above the composer. One column at every width, muted tokens only; the words use text-supporting, one step under the composer and transcript text
 * (no accent: that stays on send and "needs you"). On a phone one shows; elsewhere three show; the rest are counted. Tapping the words takes the message back to edit. */
export function QueuedChips({ queued, onCancel, onSendNow, onEdit }: { queued: readonly QueuedChip[]; onCancel: (id: string) => void; onSendNow?: ((id: string) => void) | undefined; onEdit: (item: QueuedChip) => void }) {
  const phone = useIsPhoneLayout();
  if (queued.length === 0) return null;
  const shown = queued.slice(0, phone ? 1 : MAX_VISIBLE);
  const more = queued.length - shown.length;
  return (
    // The remove button's hit area reaches past the chip; clipped here so the composer queue never scrolls sideways.
    // On a phone the composer queue scrolls (the kit caps its height), so the chips stick to its foot and stay in view.
    <div data-slot="queued-chips" className={`flex w-full min-w-0 flex-col gap-1.5 overflow-x-clip${phone ? " sticky bottom-0 bg-background" : ""}`}>
      <ul className="flex min-w-0 flex-col gap-2">
        {shown.map((q) => {
          const words = queuedWords(splitPastes(q.text, q.id).text) || i18n._({ id: "Pasted text", message: "Pasted text" });
          return (
            <li key={q.id} className="bg-card flex min-w-0 items-start gap-1.5 rounded-lg py-1 pr-1 pl-3">
              <span className="text-muted-foreground text-supporting shrink-0 py-1">{i18n._({ id: "Queued", message: "Queued" })}</span>
              <button type="button" aria-label={i18n._({ id: "Edit \"{text}\"", message: "Edit \"{text}\"", values: { text: words } })} onClick={() => onEdit(q)} className={phone ? "text-foreground/80 text-supporting min-w-0 flex-1 py-1 text-left line-clamp-2" : "text-foreground/80 text-supporting min-w-0 flex-1 truncate py-1 text-left"}>{words}</button>
              {phone ? <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={i18n._({ id: "More for \"{text}\"", message: "More for \"{text}\"", values: { text: words } })}><More /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {onSendNow ? <DropdownMenuItem onSelect={() => onSendNow(q.id)}>{i18n._({ id: "Send now", message: "Send now" })}</DropdownMenuItem> : null}
                  <DropdownMenuItem onSelect={() => onCancel(q.id)}>{i18n._({ id: "Take back", message: "Take back" })}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu> : <div className="flex shrink-0 items-center gap-4">
                {onSendNow ? <Button variant="outline" size="xs" onClick={() => onSendNow(q.id)}>{i18n._({ id: "Send now", message: "Send now" })}</Button> : null}
                <Button variant="ghost" size="icon-xs" aria-label={i18n._({ id: "Remove \"{text}\" from the queue", message: "Remove \"{text}\" from the queue", values: { text: words } })} onClick={() => onCancel(q.id)}><X /></Button>
              </div>}
            </li>
          );
        })}
      </ul>
      {more > 0 ? <span className="text-muted-foreground text-supporting px-3">{i18n._({ id: "+{count} more", message: "+{count} more", values: { count: more } })}</span> : null}
    </div>
  );
}
