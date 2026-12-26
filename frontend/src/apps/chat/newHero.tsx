import { i18n } from "@lingui/core";
import { useMemo } from "react";
import { CompanionAvatar } from "@maipai/ui/src/elements/companion-avatar";
import { Avatar as SeededAvatar } from "@maipai/ui/src/primitives/Avatar";
import { useChatHeaderData } from "@/apps/chat/chatHeaderData";
import { useCompanionAvatar, useCompanionStills } from "@/apps/chat/useCompanionAvatar";
import { companionImageUrl } from "@/apps/chat/companionImage";

/** The New screen's companion: one large picture, centered above the heading. Draws nothing until a companion is known. */
export function NewHero() {
  const data = useChatHeaderData();
  const companionId = data?.companionId ?? data?.defaultCompanionId ?? null;
  const { avatar, clips } = useCompanionAvatar(companionId);
  const stills = useCompanionStills(companionId ? [companionId] : []);
  const name = avatar?.name ?? data?.companions.find(({ id }) => id === companionId)?.name ?? data?.companionName ?? "";
  const portrait = data?.companions.find(({ id }) => id === companionId)?.portrait;
  const imageUrl = companionImageUrl(portrait, companionId ? stills[companionId] : undefined);
  const stillClips = useMemo(() => (imageUrl ? { idle: { still: imageUrl, loop: true } } : null), [imageUrl]);
  if (!companionId) return null;
  const media = avatar && clips ? <CompanionAvatar name={name} clips={clips} state="idle" size="lg" />
    : stillClips ? <CompanionAvatar name={name} clips={stillClips} state="idle" size="lg" />
    : <SeededAvatar name={name || "MaiPai"} seed={companionId} />;
  return <div data-slot="new-hero" role="img" aria-label={name || i18n._({ id: "Your companion", message: "Your companion" })} className="mb-4 flex justify-center">{media}</div>;
}
