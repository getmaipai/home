import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { Section } from "@maipai/ui/src/primitives/Section";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { api, type RobotHearingHelpState } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

/** One plain line for what Home decided about hearing help (voice separation in a busy room). */
export function hearingHelpLine(state: RobotHearingHelpState): string {
  if (state.reason === "ambient") return i18n._({ id: "Off: this robot is not set to listen all the time", message: "Off: this robot is not set to listen all the time" });
  if (state.reason === "talk_share") return i18n._({ id: "On: steady talking in the room", message: "On: steady talking in the room" });
  if (state.reason === "screen") return i18n._({ id: "On: sound from a screen", message: "On: sound from a screen" });
  if (state.reason === "two_signs") return i18n._({ id: "On: several signs of a busy room", message: "On: several signs of a busy room" });
  return i18n._({ id: "Off: the room is quiet", message: "Off: the room is quiet" });
}

export function lastLineUse(state: RobotHearingHelpState): string {
  return state.used_last_turn
    ? i18n._({ id: "It was used on the last thing said to this robot.", message: "It was used on the last thing said to this robot." })
    : i18n._({ id: "It was not used on the last thing said to this robot.", message: "It was not used on the last thing said to this robot." });
}

export function RobotHearingHelp({ deviceId }: { deviceId: string }) {
  const query = useQuery({ queryKey: ["robot-hearing-help", deviceId], queryFn: () => api.robotHearingHelp(deviceId), refetchInterval: 5000 });
  const heading = i18n._({ id: "Hearing help", message: "Hearing help" });
  return (
    <div data-testid="robot-hearing-help">
      <Section heading={heading}>
        <AsyncState data={query.data} error={query.isError} isFetching={query.isFetching} onRetry={() => query.refetch()} errorMessage={errorLine(query.error, i18n._({ id: "Could not load hearing help for this robot. Check the connection and try again.", message: "Could not load hearing help for this robot. Check the connection and try again." }))} loadingLabel={heading}>
          {(state: RobotHearingHelpState) => (
            <ItemGroup variant="card" aria-label={heading}>
              <Item size="setting">
                <ItemContent>
                  <ItemTitle>{hearingHelpLine(state)}</ItemTitle>
                  <ItemDescription>{lastLineUse(state)}</ItemDescription>
                </ItemContent>
              </Item>
            </ItemGroup>
          )}
        </AsyncState>
      </Section>
    </div>
  );
}
