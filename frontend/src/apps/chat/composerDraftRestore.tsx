import { useContext, useEffect, useRef, useState } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";
import { DraftConversationContext, TemporaryChatContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { formatDateTime } from "@/lib/format";
import { DRAFT_DELAY_MS, discardDraft, readDraft, saveDraft, type ChatDraft } from "@/apps/chat/draftStore";

/** Owns draft persistence for ComposerInputOverride; the slot renders the
 * returned props on the kit's DraftRestore Element beside its input. */
export function useComposerDraftRestore() {
  const aui = useAui();
  const text = useAuiState((s) => s.composer.text);
  const id = useContext(DraftConversationContext);
  const personId = useContext(WakeWordPersonContext)?.id;
  const temporary = useContext(TemporaryChatContext).on;
  const hadText = useRef(false);
  const [savedDraft, setSavedDraft] = useState<ChatDraft | null>(() => temporary ? null : readDraft(personId, id));

  useEffect(() => setSavedDraft(temporary ? null : readDraft(personId, id)), [personId, id, temporary]);

  useEffect(() => {
    if (temporary || !id) return;
    if (!text) {
      if (hadText.current) discardDraft(personId, id);
      return;
    }
    hadText.current = true;
    const timer = setTimeout(() => { saveDraft(personId, id, text); setSavedDraft(null); }, DRAFT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [personId, id, temporary, text]);

  if (temporary || text || !savedDraft) return null;
  return {
    draft: savedDraft.text,
    savedAt: formatDateTime(savedDraft.savedAt, { year: undefined }),
    onRestore: () => {
      aui.composer.setText(savedDraft.text);
      setSavedDraft(null);
    },
    onDiscard: () => {
      discardDraft(personId, id);
      setSavedDraft(null);
    },
  };
}
