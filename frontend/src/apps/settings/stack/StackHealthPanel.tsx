// NEEDS-ATTENTION-HOME-01: the Stack's needs-attention list inside Home. The Stack owns the page (`StackHealthPage` in `@maipai/ui`, the same one its admin
// page mounts); Home mounts it over its forwarder and decides only where a fix that says "open this screen" goes: a screen Home draws opens its tab here,
// any other opens that screen in the Stack admin (the address rules of `useStackAdminLink`).
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { StackHealthPage } from "@maipai/ui/src/stack/StackHealthPage";
import type { StackHealthItem } from "@maipai/ui/src/stack/StackClient";
import { useStackAdminLink } from "@/apps/settings/StackAdminLink";
import { homeDrawsScreen, STACK_SCREENS } from "@/apps/settings/stack/stackScreens";
import { settingsPath } from "@/shell/pages/settings/settingsAreas";
import { createHomeHealthClient } from "@/lib/stackHealthClient";

export function StackHealthPanel({ onChange }: { onChange?: (items: readonly StackHealthItem[]) => void }) {
  const client = useMemo(() => createHomeHealthClient(), []);
  const link = useStackAdminLink();
  const navigate = useNavigate();
  const openScreen = (id: string) => {
    const screen = STACK_SCREENS.find((candidate) => candidate.id === id);
    if (screen && homeDrawsScreen(id)) { navigate(settingsPath("stack", screen.tab)); return; }
    if (link.href) { window.open(`${link.href.replace(/#.*$/, "")}#/${id}`, "_blank", "noopener"); return; }
    if (screen) navigate(settingsPath("stack", screen.tab));
  };
  return <StackHealthPage client={client} onOpenScreen={openScreen} onChange={onChange} />;
}
