import { useQuery } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import { api } from "@/lib/api";

/** The line under the composer while dictating: where the speech is turned into text, as the hub reports its real path. Nothing until it says. */
export function useDictationNote(): string | undefined {
  const where = useQuery({ queryKey: ["stt-status"], queryFn: api.sttStatus, retry: false }).data?.transcribedOn;
  if (where === "hub") return i18n._({ id: "Turned into text on your home hub.", message: "Turned into text on your home hub." });
  if (where === "another_computer") return i18n._({ id: "Turned into text on your other computer.", message: "Turned into text on your other computer." });
  return undefined;
}
