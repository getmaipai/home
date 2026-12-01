// ACTIVITY-HOME-01: the Stack's Activity screen inside Home. The Stack owns the page (`StackActivityPage` in `@maipai/ui`, the same one its admin page
// mounts); Home mounts it over its forwarder and decides only where a link to another screen goes (the rules of `StackHealthPanel`).
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { StackActivityPage } from "@maipai/ui/src/stack/StackActivityPage";
import { useStackAdminLink } from "@/apps/settings/StackAdminLink";
import { homeDrawsScreen, STACK_SCREENS } from "@/apps/settings/stack/stackScreens";
import { settingsPath } from "@/shell/pages/settings/settingsAreas";
import { createHomeActivityClient } from "@/lib/stackActivityClient";

export function StackActivityPanel() {
  const client = useMemo(() => createHomeActivityClient(), []);
  const link = useStackAdminLink();
  const navigate = useNavigate();
  const openScreen = (id: string) => {
    const screen = STACK_SCREENS.find((candidate) => candidate.id === id);
    if (screen && homeDrawsScreen(id)) { navigate(settingsPath("stack", screen.tab)); return; }
    if (link.href) { window.open(`${link.href.replace(/#.*$/, "")}#/${id}`, "_blank", "noopener"); return; }
    if (screen) navigate(settingsPath("stack", screen.tab));
  };
  return <StackActivityPage client={client} onOpenScreen={openScreen} />;
}
