import { useEffect, useState } from "react";
import { create } from "zustand";
import type { Roster } from "@/lib/api";
import { useSharedReads } from "@/lib/sharedReads";
import { enterSubmitMode, type EnterSetting } from "@/apps/chat/composerEnter";

// `ui.enter_sends` (person scope, backend/src/settings/uiKeys.ts): one store per person so the composer reads it once.
const useStore = create<{ byPersonId: Record<string, EnterSetting> }>(() => ({ byPersonId: {} }));
const fetched = new Set<string>();

/** Test hook: forget what was fetched and chosen. */
export function resetEnterSendsForTests() {
  fetched.clear();
  useStore.setState({ byPersonId: {} });
}

const isTouchNow = () => typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;

function useTouch(): boolean {
  const [touch, setTouch] = useState(isTouchNow);
  useEffect(() => {
    if (typeof matchMedia === "undefined") return;
    const media = matchMedia("(pointer: coarse)");
    const update = () => setTouch(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);
  return touch;
}

/** The composer's `submitMode`: Enter or Ctrl/Cmd+Enter sends, from the device and the person's `ui.enter_sends` choice. */
export function useEnterSubmitMode(person: Pick<Roster, "id"> | null): "enter" | "ctrlEnter" {
  const id = person?.id ?? "";
  const setting = useStore((s) => s.byPersonId[id] ?? "auto");
  const isTouch = useTouch();
  const reads = useSharedReads();
  useEffect(() => {
    if (!id || fetched.has(id)) return;
    fetched.add(id);
    reads
      .settingsValues(`person:${id}`)
      .then((values) => {
        const value = values.find((v) => v.key === "ui.enter_sends")?.value;
        if (value === "on" || value === "off") useStore.setState((s) => ({ byPersonId: { ...s.byPersonId, [id]: value } }));
      })
      .catch(() => {
        fetched.delete(id);
      });
  }, [id, reads]);
  return enterSubmitMode({ isTouch, setting });
}
