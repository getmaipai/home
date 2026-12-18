// PERCEPT-54: Home's live answers for selfKnowledge.ts: the real voices, languages, switches, robots and models. Read only when a turn
// asks the companion about itself, never otherwise.
import type { PersonRow } from "@/types";
import { isOwnerOrAdmin } from "@/lib/access";
import { isDeviceConnected } from "@/lib/deviceCommands";
import { listDevicesByKind } from "@/lib/devices";
import { getHouseholdSettingValue } from "@/lib/settings";
import { getStackClient, isStackConfigured } from "@/lib/stackEngine";
import { getOfferedVoices } from "@/lib/voiceResolve";
import { SUPPORTED_LOCALES } from "@/lib/supportedLocales";
import { defaultDocsRoot, selfKnowledgeLine, selfQuestionKind, type SelfKnowledgeDeps } from "@/lib/selfKnowledge";

/** Household switches a person may be told about, by the words the screen uses. */
const SWITCHES: Record<string, string> = { "Care alerts": "care.enabled", "Cameras": "perception.cameras", "Thing memory": "perception.thing_memory", "Web research": "research.max_web" };

async function models(): Promise<string[]> {
  if (!isStackConfigured()) return [];
  try {
    const found = await Promise.race([getStackClient().roles(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500))]);
    return (found?.roles ?? []).flatMap((r) => (r.model?.id ? [`${r.label}: ${r.model.id}`] : []));
  } catch { return []; }
}

export async function liveSelfKnowledgeLine(question: string, actor: PersonRow, band: "child" | "teen" | "adult"): Promise<string> {
  if (!selfQuestionKind(question)) return "";
  const admin = isOwnerOrAdmin(actor);
  const switches: Record<string, boolean> = {};
  for (const [name, key] of Object.entries(SWITCHES)) {
    const value = getHouseholdSettingValue(key as never);
    if (typeof value === "boolean") switches[name] = value;
  }
  const deps: SelfKnowledgeDeps = {
    docsRoot: defaultDocsRoot(),
    householdLocale: String(getHouseholdSettingValue("household.locale") ?? "en-US"),
    locales: SUPPORTED_LOCALES,
    voices: (await getOfferedVoices()) ?? [],
    robots: listDevicesByKind("robot").map((d) => ({ name: d.name, online: isDeviceConnected(d.id) })),
    models: admin ? await models() : [],
    switches,
    secrets: [],
  };
  return selfKnowledgeLine(question, { band, admin }, deps);
}
