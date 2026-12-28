// Row 28: what this chat, and its project folder, used on the engine. Real counts only; no price or electricity figure, Home holds none.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { DialogDescription, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { request } from "@/lib/api";
import { formatNumber } from "@/lib/format";

export interface UsageTotals { turns: number; calls: number; input_tokens: number; cache_read_tokens: number; output_tokens: number; total_tokens: number; unmeasured_calls: number }
export interface ChatUsage { chat: UsageTotals; project: (UsageTotals & { name: string; chats: number }) | null }

export const chatUsageApi = { get: (id: string) => request<ChatUsage>(`/api/conversations/${encodeURIComponent(id)}/usage`) };

const t = (message: string, values?: Record<string, string>) => i18n._({ id: message, message, values });

function Figures({ title, sum }: { title: string; sum: UsageTotals }) {
  const rows: [string, number][] = [[t("Total tokens"), sum.total_tokens], [t("New input"), sum.input_tokens], [t("Read from cache"), sum.cache_read_tokens], [t("Output"), sum.output_tokens], [t("Model calls"), sum.calls]];
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-supporting font-medium">{title}</h3>
      {sum.calls === 0 ? <p className="text-supporting text-muted-foreground">{t("No engine counts recorded yet.")}</p> : (
        <ItemGroup variant="card">
          {rows.map(([label, value], index) => (
            <Fragment key={label}>
              {index > 0 ? <ItemSeparator variant="inset" /> : null}
              <Item size="setting">
                <ItemContent><ItemTitle>{label}</ItemTitle><ItemDescription className="tabular-nums">{formatNumber(value)}</ItemDescription></ItemContent>
              </Item>
            </Fragment>
          ))}
        </ItemGroup>
      )}
      {sum.unmeasured_calls > 0 ? <p className="text-supporting text-muted-foreground">{t("{count} of the calls reported no counts.", { count: formatNumber(sum.unmeasured_calls) })}</p> : null}
    </section>
  );
}

/** The dialog's insides; the header bar owns the Dialog itself and mounts this only while it is open. */
export function ChatUsageBody({ conversationId }: { conversationId: string }) {
  const usage = useQuery({ queryKey: ["chat-usage", conversationId], queryFn: () => chatUsageApi.get(conversationId), retry: false, staleTime: 0 });
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("Usage")}</DialogTitle>
        <DialogDescription>{t("Token counts from the engine, for your own chats.")}</DialogDescription>
      </DialogHeader>
      {usage.data ? <>
        <Figures title={t("This chat")} sum={usage.data.chat} />
        {usage.data.project ? <Figures title={t("Project {name}", { name: usage.data.project.name })} sum={usage.data.project} /> : null}
      </> : <p role="status" className="text-supporting text-muted-foreground">{usage.isError ? t("Could not load the usage. Check that Home is running, then open this again.") : t("Loading.")}</p>}
    </>
  );
}
