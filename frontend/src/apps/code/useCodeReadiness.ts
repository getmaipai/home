// CODE-FIX-02: the one hook the Code app reads to know whether a message can run (GET /api/code/readiness). It returns the notice in Chat's own value type, so the
// New session page and the session view fill the kit's composer notice slot with Chat's line (ChatComposerNotice) and add no status UI of their own. Owners and admins
// get the Repairs link; everyone else gets the plain line. While the answer is unknown, or Code is ready, the notice is null: a failed read never blocks a person.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { codeApi, type CodeReadiness } from "./codeApi";
import type { ChatComposerNoticeValue } from "@/apps/chat/chatThreadContexts";

export const CODE_READINESS_KEY = ["code-readiness"];

/** The one wording of the Code readiness notice, everywhere it shows (New screen, in the thread, the chats list): a dot, at most four words, and Fix for an admin.
 *  Which piece is down and what to do live on the Repairs page, not here. */
export function codeReadinessNotice(data: Pick<CodeReadiness, "reason" | "can_fix">): ChatComposerNoticeValue {
  const text = data.reason === "not_paused" ? i18n._({ id: "Coding is paused", message: "Coding is paused" }) : i18n._({ id: "Coding is not ready", message: "Coding is not ready" });
  return { text, repairsLink: data.can_fix ? i18n._({ id: "Fix", message: "Fix" }) : null, level: "red" };
}

export function useCodeReadiness(enabled = true): { ready: boolean | null; reason?: string; notice: ChatComposerNoticeValue | null; computer?: string; modelName?: string | null } {
  const query = useQuery({ queryKey: CODE_READINESS_KEY, queryFn: codeApi.readiness, retry: false, refetchInterval: enabled ? 15_000 : false, staleTime: 5_000, enabled });
  const data = query.data;
  if (!data) return { ready: null, notice: null };
  const where = { ...(data.computer ? { computer: data.computer } : {}), modelName: data.model_name ?? null };
  if (data.ready !== false) return { ready: true, notice: null, ...where };
  return { ready: false, reason: data.reason, notice: codeReadinessNotice(data), ...where };
}
