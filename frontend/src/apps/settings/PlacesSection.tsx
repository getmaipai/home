import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Section } from "@maipai/ui/src/primitives/Section";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { api, type PlaceInfo } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { formatDateTime } from "@/lib/format";
import { StatusCard } from "@maipai/ui/src/elements/status-card";

type Thing = PlaceInfo["things"][number];

function sourceName(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** PLACE-07: the admin's view of what the robots remember about places. Owner and admin only; the hub enforces it too. */
export function PlacesSection() {
  const queryClient = useQueryClient();
  const query = useQuery<{ places: PlaceInfo[] }>({ queryKey: ["place-memory"], queryFn: api.places });
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmingThing, setConfirmingThing] = useState<Thing | null>(null);
  const [confirmingPlace, setConfirmingPlace] = useState<PlaceInfo | null>(null);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["place-memory"] });
  }

  async function saveName(place: PlaceInfo) {
    const name = draft.trim();
    if (!name) return;
    setError(null);
    try {
      await api.renamePlace(place.id, name);
      await refresh();
      setRenaming(null);
    } catch (cause) {
      setError(errorLine(cause, i18n._({ id: "Could not rename that place.", message: "Could not rename that place." })));
    }
  }

  async function forgetThing(thing: Thing) {
    setError(null);
    try {
      await api.forgetPlaceThing(thing.id);
      await refresh();
      setConfirmingThing(null);
    } catch (cause) {
      setError(errorLine(cause, i18n._({ id: "Could not forget that thing.", message: "Could not forget that thing." })));
    }
  }

  async function forgetOne(place: PlaceInfo) {
    setError(null);
    try {
      await api.forgetPlace(place.id);
      await refresh();
      setConfirmingPlace(null);
    } catch (cause) {
      setError(errorLine(cause, i18n._({ id: "Could not forget that place.", message: "Could not forget that place." })));
    }
  }

  async function forgetEverything() {
    setError(null);
    try {
      await api.forgetAllPlaces();
      await refresh();
      setConfirmingAll(false);
    } catch (cause) {
      setError(errorLine(cause, i18n._({ id: "Could not forget every place.", message: "Could not forget every place." })));
    }
  }

  return (
    <Section heading={i18n._({ id: "Places the robot knows", message: "Places the robot knows" })}>
      {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
      <AsyncState data={query.data} error={query.isError} isFetching={query.isFetching} onRetry={() => query.refetch()} errorMessage={i18n._({ id: "Could not load the places the robot knows.", message: "Could not load the places the robot knows." })} loadingLabel={i18n._({ id: "Loading places", message: "Loading places" })}>
        {(result) => (result.places ?? []).length === 0 ? <EmptyState icon="map-pin" text={i18n._({ id: "No places yet. Set the robot down in a room and it looks around.", message: "No places yet. Set the robot down in a room and it looks around." })} /> : (
          <div className="flex flex-col gap-4">
            {(result.places ?? []).map((place) => (
              <Card key={place.id}>
                <CardHeader>
                  <CardTitle>{place.name}</CardTitle>
                  <CardDescription>{i18n._({ id: "Last seen {whenText}", message: "Last seen {whenText}", values: { whenText: formatDateTime(place.updated_at) } })}</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex min-w-0 flex-col gap-3">
                    {renaming === place.id ? (
                      <div className="flex gap-2">
                        <Input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={i18n._({ id: "New name for this place", message: "New name for this place" })} />
                        <Button onClick={() => void saveName(place)}>{i18n._({ id: "Save", message: "Save" })}</Button>
                        <Button variant="ghost" onClick={() => setRenaming(null)}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
                      </div>
                    ) : null}
                    <ItemGroup variant="card" aria-label={i18n._({ id: "Things in {name}", message: "Things in {name}", values: { name: place.name } })}>
                      {place.things.map((thing) => (
                        <Item key={thing.id} size="setting">
                          <ItemContent>
                            <ItemTitle>{[thing.label, thing.brand, thing.model].filter(Boolean).join(" · ")}</ItemTitle>
                            {thing.guesses.map((guess, index) => (
                              <span key={`${thing.id}-guess-${index}`} className="text-supporting text-muted-foreground">
                                {guess.statement}
                                {guess.source_urls?.map((url, urlIndex) => (
                                  <span key={`${url}-${urlIndex}`}>{" "}<a href={url} target="_blank" rel="noopener noreferrer" className="underline">{sourceName(url)}</a></span>
                                ))}
                              </span>
                            ))}
                          </ItemContent>
                          <ItemActions>
                            {confirmingThing?.id === thing.id ? (
                              <>
                                <Button size="sm" variant="destructive" onClick={() => void forgetThing(thing)}>{i18n._({ id: "Forget", message: "Forget" })}</Button>
                                <Button size="sm" variant="ghost" onClick={() => setConfirmingThing(null)}>{i18n._({ id: "Keep it", message: "Keep it" })}</Button>
                              </>
                            ) : (
                              <Button size="sm" variant="ghost" aria-label={i18n._({ id: "Forget {label}", message: "Forget {label}", values: { label: thing.label } })} onClick={() => setConfirmingThing(thing)}>{i18n._({ id: "Forget", message: "Forget" })}</Button>
                            )}
                          </ItemActions>
                        </Item>
                      ))}
                    </ItemGroup>
                  </div>
                </CardContent>
                {renaming === place.id ? null : (
                  <CardFooter>
                    <div className="flex flex-wrap gap-2">
                      {confirmingPlace?.id === place.id ? (
                        <>
                          <Button size="sm" variant="destructive" onClick={() => void forgetOne(place)}>{i18n._({ id: "Forget this place", message: "Forget this place" })}</Button>
                          <Button size="sm" variant="ghost" onClick={() => setConfirmingPlace(null)}>{i18n._({ id: "Keep it", message: "Keep it" })}</Button>
                        </>
                      ) : (
                        <>
                          <Button size="sm" variant="outline" aria-label={i18n._({ id: "Rename {name}", message: "Rename {name}", values: { name: place.name } })} onClick={() => { setDraft(place.name); setRenaming(place.id); }}>{i18n._({ id: "Rename", message: "Rename" })}</Button>
                          <Button size="sm" variant="ghost" aria-label={i18n._({ id: "Forget {name}", message: "Forget {name}", values: { name: place.name } })} onClick={() => setConfirmingPlace(place)}>{i18n._({ id: "Forget this place", message: "Forget this place" })}</Button>
                        </>
                      )}
                    </div>
                  </CardFooter>
                )}
              </Card>
            ))}
            <div className="flex justify-end gap-2">
              {confirmingAll ? (
                <>
                  <Button variant="destructive" onClick={() => void forgetEverything()}>{i18n._({ id: "Forget all places", message: "Forget all places" })}</Button>
                  <Button variant="ghost" onClick={() => setConfirmingAll(false)}>{i18n._({ id: "Keep them", message: "Keep them" })}</Button>
                </>
              ) : (
                <Button variant="ghost" onClick={() => setConfirmingAll(true)}>{i18n._({ id: "Forget all places", message: "Forget all places" })}</Button>
              )}
            </div>
          </div>
        )}
      </AsyncState>
    </Section>
  );
}