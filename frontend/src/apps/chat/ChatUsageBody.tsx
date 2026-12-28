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

/** The dialog's insides; the header bar owns the Dialog itself and mounts this only while it is open. */
export function ChatUsageBody({ conversationId }: { conversationId: string }) {
  const usage = useQuery({ queryKey: ["chat-usage", conversationId], queryFn: () => chatUsageApi.get(conversationId), retry: false, staleTime: 0 });
  const sums: [string, UsageTotals][] = usage.data ? [[t("This chat"), usage.data.chat], ...(usage.data.project ? [[t("Project {name}", { name: usage.data.project.name }), usage.data.project] as [string, UsageTotals]] : [])] : [];
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("Usage")}</DialogTitle>
        <DialogDescription>{t("Token counts from the engine, for your own chats.")}</DialogDescription>
      </DialogHeader>
      {sums.map(([title, sum]) => (
        <ItemGroup key={title} variant="card" role="region" aria-label={title}>
          <Item size="setting">
            <ItemContent>
              <ItemTitle>{title}</ItemTitle>
              {sum.calls === 0 ? <ItemDescription>{t("No engine counts recorded yet.")}</ItemDescription> : null}
              {sum.unmeasured_calls > 0 ? <ItemDescription>{t("{count} of the calls reported no counts.", { count: formatNumber(sum.unmeasured_calls) })}</ItemDescription> : null}
            </ItemContent>
          </Item>
          {sum.calls === 0 ? null : ([[t("Total tokens"), sum.total_tokens], [t("New input"), sum.input_tokens], [t("Read from cache"), sum.cache_read_tokens], [t("Output"), sum.output_tokens], [t("Model calls"), sum.calls]] as [string, number][]).map(([label, value]) => (
            <Fragment key={label}>
              <ItemSeparator variant="inset" />
              <Item size="setting">
                <ItemContent><ItemTitle>{label}</ItemTitle><ItemDescription className="tabular-nums">{formatNumber(value)}</ItemDescription></ItemContent>
              </Item>
            </Fragment>
          ))}
        </ItemGroup>
      ))}
      {usage.data ? null : (
        <Item role="status" size="setting">
          <ItemContent><ItemDescription>{usage.isError ? t("Could not load the usage. Check that Home is running, then open this again.") : t("Loading.")}</ItemDescription></ItemContent>
        </Item>
      )}
    </>
  );
}
