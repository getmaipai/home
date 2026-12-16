import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { api } from "@/lib/api";
import { useHubMutation } from "@/lib/useHubMutation";

/** INBOUND-TELEGRAM-01: link my own Telegram with a one-time code. Drawn only while the household's switch is on. */
export function TelegramLink() {
  const status = useQuery({ queryKey: ["telegram-link"], queryFn: api.telegramLink });
  const [code, setCode] = useState<string | null>(null);
  const make = useHubMutation({ verb: "make a code", mutationFn: () => api.telegramLinkCode(), onSuccess: (made) => setCode(made.code) });
  const remove = useHubMutation({ verb: "unlink Telegram", mutationFn: () => api.telegramUnlink(), onSuccess: () => { setCode(null); void status.refetch(); } });
  if (!status.data?.available && !status.data?.linked) return null;
  return <div className="grid gap-2 py-3">
    <p className="m-0">{i18n._({ id: "Message MaiPai from Telegram", message: "Message MaiPai from Telegram" })}</p>
    <p className="m-0 text-muted-foreground">{i18n._({ id: "Telegram does not encrypt these chats, so what you type and the answers pass through its servers. Answers use nothing about your household, and no tools run.", message: "Telegram does not encrypt these chats, so what you type and the answers pass through its servers. Answers use nothing about your household, and no tools run." })}</p>
    {code ? <p className="m-0" role="status">{i18n._({ id: "Send this to the bot within 10 minutes: /pair {code}", message: "Send this to the bot within 10 minutes: /pair {code}", values: { code } })}</p> : null}
    <div className="flex flex-wrap gap-2">
      {status.data?.available ? <Button variant="outline" disabled={make.busy} onClick={() => void make.run(undefined)}>{i18n._({ id: "Get a code", message: "Get a code" })}</Button> : null}
      {status.data?.linked ? <Button variant="outline" disabled={remove.busy} onClick={() => void remove.run(undefined)}>{i18n._({ id: "Unlink Telegram", message: "Unlink Telegram" })}</Button> : null}
    </div>
  </div>;
}
