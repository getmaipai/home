import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/** The chosen name inside a person's settings values, or null. */
export function assistantNameFrom(values: unknown): string | null {
  const value = Array.isArray(values) ? (values as { key?: string; value?: unknown }[]).find((setting) => setting.key === "persona.assistant_name")?.value : undefined;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** ASSIST-NAME-01: the name this person gave their assistant, or null. Reads the same cached settings values the chat page uses. */
export function useAssistantName(personId: string | undefined): string | null {
  const values = useQuery({ queryKey: ["settings-values", `person:${personId}`], queryFn: () => api.settingsValues(`person:${personId}`), enabled: Boolean(personId) });
  return assistantNameFrom(values.data);
}
