import { i18n } from "@lingui/core";
import { notify } from "@/lib/notify";

export type ChatExportFormat = "md" | "txt";

/** CHAT-20: the file name the server chose (slugified title and date), read from Content-Disposition. */
function serverFilename(header: string | null, format: ChatExportFormat): string {
  return /filename="([^"]+)"/.exec(header ?? "")?.[1] ?? `chat.${format}`;
}

/** CHAT-20: ask the hub for this chat as a file and hand it to the browser's save step. A refusal is shown as the hub's own plain sentence. */
export async function downloadChatExport(conversationId: string, format: ChatExportFormat): Promise<void> {
  try {
    const res = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/export?format=${format}`, { credentials: "include" });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: unknown };
      notify.warning(typeof body.error === "string" ? body.error : i18n._({ id: "This chat could not be exported. Try again.", message: "This chat could not be exported. Try again." }));
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = serverFilename(res.headers.get("content-disposition"), format);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  } catch {
    notify.warning(i18n._({ id: "This chat could not be exported. Check your connection and try again.", message: "This chat could not be exported. Check your connection and try again." }));
  }
}
