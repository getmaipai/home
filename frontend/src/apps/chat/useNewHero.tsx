import { i18n } from "@lingui/core";
import { useMemo, type ReactNode } from "react";
import { CompanionAvatar } from "@maipai/ui/src/elements/companion-avatar";
import { useChatHeaderData } from "@/apps/chat/chatHeaderData";
import { useCompanionAvatar, useCompanionStills } from "@/apps/chat/useCompanionAvatar";
import { companionImageUrl } from "@/apps/chat/companionImage";
import { useCompanionPaneOpen } from "@/shell/ambientHeaderContext";

/** The New screen's companion for the kit CharacterHero: its name and large picture, or null until a companion is known, or while the companion pane already shows them. */
export function useNewHero(): { name: string; media: ReactNode } | null {
  const data = useChatHeaderData();
  const paneOpen = useCompanionPaneOpen();
  const companionId = data?.companionId ?? data?.defaultCompanionId ?? null;
  const { avatar, clips } = useCompanionAvatar(companionId);
  const stills = useCompanionStills(companionId ? [companionId] : []);
  const name = avatar?.name ?? data?.companions.find(({ id }) => id === companionId)?.name ?? data?.companionName ?? "";
  const portrait = data?.companions.find(({ id }) => id === companionId)?.portrait;
  const imageUrl = companionImageUrl(portrait, companionId ? stills[companionId] : undefined);
  const stillClips = useMemo(() => (imageUrl ? { idle: { still: imageUrl, loop: true } } : null), [imageUrl]);
  if (!companionId || paneOpen) return null;
  const media = avatar && clips ? <CompanionAvatar name={name} clips={clips} state="idle" size="fill" />
    : stillClips ? <CompanionAvatar name={name} clips={stillClips} state="idle" size="fill" />
    : undefined;
  return { name: name || i18n._({ id: "Your companion", message: "Your companion" }), media };
}
