// CODE-FIX-02: the one hook the Code app reads to know whether a message can run (GET /api/code/readiness). It returns the notice in Chat's own value type, so the
// New session page and the session view fill the kit's composer notice slot with Chat's line (ChatComposerNotice) and add no status UI of their own. Owners and admins
// get the Repairs link; everyone else gets the plain line. While the answer is unknown, or Code is ready, the notice is null: a failed read never blocks a person.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { codeApi, type CodeReadiness } from "./codeApi";
import type { ChatComposerNoticeValue } from "@/apps/chat/chatThreadContexts";

export const CODE_READINESS_KEY = ["code-readiness"];

export type CodeReadinessState = "ready" | "starting" | "not_ready" | "paused";

/** The one readiness state of Coding, from the readiness answer and the session's own state (a paused session counts). Everything that draws a Coding notice reads this and nothing else. */
export function codeReadinessState(data: Pick<CodeReadiness, "ready" | "reason"> | null | undefined, sessionState?: string): CodeReadinessState {
  if (data && data.ready === false) {
    if (data.reason === "restarting") return "starting";
    if (data.reason === "not_paused" || data.reason === "paused_by_admin") return "paused";
    return "not_ready";
  }
  return sessionState === "paused" ? "paused" : "ready";
}

/** The one wording of the Code readiness notice, everywhere it shows (New screen, in the thread, the chats list): a dot, at most four words, and Fix for an admin.
 *  Starting has no action. Which piece is down and what to do live on the Repairs page, not here. Ready has no notice. */
export function codeReadinessNotice(data: Pick<CodeReadiness, "ready" | "reason" | "can_fix">, sessionState?: string): ChatComposerNoticeValue | null {
  const state = codeReadinessState(data, sessionState);
  const fix = data.can_fix ? i18n._({ id: "Fix", message: "Fix" }) : null;
  if (state === "ready") return null;
  if (state === "starting") return { text: i18n._({ id: "Coding is starting", message: "Coding is starting" }), repairsLink: null, level: "amber" };
  if (state === "paused") return { text: i18n._({ id: "Coding is paused", message: "Coding is paused" }), repairsLink: fix, level: "red" };
  return { text: i18n._({ id: "Coding is not ready", message: "Coding is not ready" }), repairsLink: fix, level: "red" };
}

export function useCodeReadiness(enabled = true, sessionState?: string): { ready: boolean | null; state: CodeReadinessState; reason?: string; notice: ChatComposerNoticeValue | null; computer?: string; modelName?: string | null } {
  const query = useQuery({ queryKey: CODE_READINESS_KEY, queryFn: codeApi.readiness, retry: false, refetchInterval: enabled ? 15_000 : false, staleTime: 5_000, enabled });
  const data = query.data;
  if (!data) return { ready: null, state: codeReadinessState(null, sessionState), notice: sessionState === "paused" ? codeReadinessNotice({ ready: true, reason: "ready", can_fix: false }, sessionState) : null };
  const where = { ...(data.computer ? { computer: data.computer } : {}), modelName: data.model_name ?? null };
  const state = codeReadinessState(data, sessionState);
  const notice = codeReadinessNotice(data, sessionState);
  if (data.ready !== false) return { ready: true, state, notice, ...where };
  return { ready: false, state, reason: data.reason, notice, ...where };
}
