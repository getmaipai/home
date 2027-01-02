import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { readSettingsLayout, rememberSettingsLayout } from "@/shell/pages/settings/settingsLayoutMemory";
import { api, isOwnerOrAdminRole, type Roster } from "@/lib/api";
import { meetsMinRole } from "@/apps/people/roles";
import { useFamilyCalendarAccess } from "@/apps/familyCalendar/useFamilyCalendarAccess";
import { viewerBand } from "@/shell/pages/settings/settingsViewer";

/** The capability ids an area's `needs` can name, from what this home has
 * (APP-SET-02). The Coding check reads only the signed-in person's own key
 * eligibility. Child and teen profiles make no unrelated capability reads:
 * - `wakeword.assets`: the wake-word detector is installed (adults and up).
 * - `robot.paired`: a robot is paired (an admin asks for the household's,
 *   an adult for their own devices).
 * - `household.has_child`: the roster has a child (adult accounts only).
 * - `coding.allowed_for_me`: the signed-in person may manage their Coding keys (their own access check).
 * - `calendar.eligible`: the hub offers this person the family calendar (their own sharing switch is listed). */
export function useSettingsCapabilities(person: Roster, includeCodingAccess = false): { capabilities: readonly string[]; ready: boolean } {
  const adultOrUp = meetsMinRole(person.role, "adult");
  const adultBand = viewerBand(person) === "adult";
  const admin = isOwnerOrAdminRole(person.role);
  const wakeword = useQuery({ queryKey: ["wakeword-assets"], queryFn: () => api.wakewordStatus(), enabled: adultOrUp });
  const robots = useQuery({
    queryKey: ["settings-robots", admin ? "household" : "mine"],
    queryFn: async () => (admin ? await api.robotDevices() : await api.devices({ kind: "robot" })),
    enabled: adultOrUp && adultBand,
  });
  const settingsCapabilities = useQuery({
    queryKey: ["settings-capabilities"],
    queryFn: () => api.settingsCapabilities(),
    enabled: adultOrUp,
  });
  const people = useQuery({ queryKey: ["people"], queryFn: () => api.people(), enabled: adultOrUp && adultBand });
  const coding = useQuery({ queryKey: ["coding-access", person.id], queryFn: api.codingAccess, enabled: includeCodingAccess && person.role !== "guest" });
  const calendar = useFamilyCalendarAccess(person);
  const capabilities: string[] = [];
  if (wakeword.data?.installed === true) capabilities.push("wakeword.assets");
  if ((robots.data?.length ?? 0) > 0) capabilities.push("robot.paired");
  if (adultOrUp && settingsCapabilities.data?.robotsEnabled === true) capabilities.push("robots.enabled");
  if (people.data?.some((entry) => entry.role === "child")) capabilities.push("household.has_child");
  if (coding.data?.allowed === true) capabilities.push("coding.allowed_for_me");
  if (coding.data?.accounts === true) capabilities.push("coding.accounts");
  if (calendar === true) capabilities.push("calendar.eligible");
  const settled = (query: { isLoading: boolean; fetchStatus: string }) => !query.isLoading || query.fetchStatus === "idle";
  const ready = settled(wakeword) && settled(robots) && settled(settingsCapabilities) && settled(people) && settled(coding) && calendar !== undefined;
  // UI-SPEED-03: the ids are remembered for the next visit (ids only), so a Settings page can draw before these reads answer.
  const ids = capabilities.join(",");
  useEffect(() => {
    if (!ready) return;
    // A caller that does not read Coding access keeps what another page learned about it.
    const kept = includeCodingAccess ? [] : (readSettingsLayout(person.id)?.capabilities ?? []).filter((id) => id.startsWith("coding."));
    rememberSettingsLayout(person.id, { capabilities: [...(ids ? ids.split(",") : []), ...kept] });
  }, [ready, ids, includeCodingAccess, person.id]);
  return { capabilities, ready };
}
