// IMMERSIVE-01 (owner, 2026-11-28): on a phone the Now Playing screen is the whole screen: the app header and tabs step aside and one round Back
// button floats over the art, top left. The kit Player marks itself `data-immersive` once it has read the art's colour; the kit stylesheet hides the app header
// for that state, and this draws the way back. Wider screens never show it.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { getIcon } from "@maipai/ui/src/icons";

const IMMERSIVE = '[data-slot="player"][data-immersive="true"]';
const PHONE = "(max-width: 639.98px)";

export function useImmersivePlayer(): boolean {
  const read = () => typeof document !== "undefined" && typeof window !== "undefined" && window.matchMedia?.(PHONE).matches === true && document.querySelector(IMMERSIVE) !== null;
  const [on, setOn] = useState(read);
  useEffect(() => {
    const check = () => setOn(read());
    check();
    const watcher = new MutationObserver(check);
    watcher.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-immersive"] });
    const media = window.matchMedia?.(PHONE);
    media?.addEventListener("change", check);
    return () => { watcher.disconnect(); media?.removeEventListener("change", check); };
  }, []);
  return on;
}

export function ImmersivePlayerBack() {
  const on = useImmersivePlayer();
  const navigate = useNavigate();
  if (!on) return null;
  const Back = getIcon("chevron-left");
  return (
    <div data-slot="immersive-back" className="fixed start-3 top-[max(0.75rem,env(safe-area-inset-top))] z-50">
      <Button type="button" variant="secondary" size="icon" aria-label={i18n._({ id: "Back", message: "Back" })} onClick={() => navigate(-1)}>
        <Back aria-hidden="true" />
      </Button>
    </div>
  );
}
