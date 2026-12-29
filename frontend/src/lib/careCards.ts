// CARE-CARD-01: the emergency and allergy cards of the people and pets you may see (backend routes/careCards.ts).
import type { CareCard } from "@maipai/spec/gen/ts/care-card.js";
import { request } from "@/lib/api";

export type CareValues = Pick<CareCard, "shared" | "allergies" | "conditions" | "medicines" | "contacts" | "clinician" | "notes">;
export interface CareSubject { id: string; name: string; kind: "person" | "pet"; can_edit: boolean; card: CareCard | null }

export const careApi = {
  list: () => request<CareSubject[]>("/api/care-cards"),
  save: (id: string, values: CareValues) => request<CareCard>(`/api/care-cards/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(values) }),
  remove: (id: string) => request<{ id: string }>(`/api/care-cards/${encodeURIComponent(id)}`, { method: "DELETE" }),
};
