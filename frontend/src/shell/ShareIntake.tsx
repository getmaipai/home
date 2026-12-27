// Puts what another app shared into a new chat's composer, unsent. Files go through `composer().addAttachment`, the call the
// "+" menu uses, so the adapter's types, size limits, age gates and refusal toasts apply unchanged.
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAui } from "@assistant-ui/react";
import { i18n } from "@lingui/core";
import { takeShare, type SharedContent } from "@/lib/share/shareStash";
import { notify } from "@/lib/notify";

/** How long to wait for the picture capability to load before attaching anyway (the adapter then says why it refuses). */
const READY_WAIT_MS = 4000;

export function ShareIntake({ personId, ready, take = takeShare }: { personId: string; ready: boolean; take?: (personId: string) => Promise<SharedContent | null> }) {
  const aui = useAui();
  const [params, setParams] = useSearchParams();
  const flag = params.get("shared");
  const [waited, setWaited] = useState(false);
  const taken = useRef(false);

  useEffect(() => {
    if (flag !== "1") return;
    const timer = window.setTimeout(() => setWaited(true), READY_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [flag]);

  useEffect(() => {
    if (!flag || taken.current || (flag === "1" && !ready && !waited)) return;
    taken.current = true;
    const next = new URLSearchParams(params);
    next.delete("shared");
    setParams(next, { replace: true });
    if (flag !== "1") {
      notify.warning(i18n._({ id: "Sign in first, then share it again.", message: "Sign in first, then share it again." }), { id: "share-problem" });
      return;
    }
    void take(personId).then(async (share) => {
      if (!share) return;
      const composer = aui.composer();
      const typed = composer.getState().text;
      if (share.text) composer.setText(typed ? `${typed}\n${share.text}` : share.text);
      // A refused file reports through composer.attachmentAddError (toast).
      for (const file of share.files) await Promise.resolve(aui.composer().addAttachment(file)).catch(() => {});
    }).catch(() => notify.warning(i18n._({ id: "That did not come through. Share it again.", message: "That did not come through. Share it again." }), { id: "share-problem" }));
  }, [flag, ready, waited, personId, take, aui, params, setParams]);

  return null;
}
