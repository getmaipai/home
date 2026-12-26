// CODE-09 readiness at the top of the chat list (desktop rail and phone chats sheet): the same notice, from the same definition, as the New screen and the thread.
import { ChatComposerNotice } from "@/apps/chat/chatThreadSlots";
import { ChatComposerNoticeContext } from "@/apps/chat/chatThreadContexts";
import type { CodeReadiness } from "./codeApi";
import { codeReadinessNotice } from "./useCodeReadiness";

export function CodeNotReadyNote({ readiness }: { readiness: CodeReadiness }) {
  return (
    <p data-slot="code-not-ready" className="px-2.5 pb-1 text-supporting text-muted-foreground">
      <ChatComposerNoticeContext.Provider value={codeReadinessNotice(readiness)}><ChatComposerNotice /></ChatComposerNoticeContext.Provider>
    </p>
  );
}
