// MEDIA-ONLINE-01: the Videos app's "From YouTube" page reads its two lists (two scopes of `channels`: a manifest holds 16 data ids and Video is full). Adults only; anyone else gets nothing.
import { registerMediaAppData } from "./appHost";
import { homeLevels } from "./youtubeBrowse";
import { followName, followStateText, followTargets, listFollows } from "./youtubeSaved";

registerMediaAppData("video", (person, dataId, params) => {
  if (dataId !== "channels") return null;
  if (params.scope === "youtube-targets") {
    // The typed link travels with each row, so the row's button sends both the link and the person.
    return followTargets(person).map((target) => ({ id: target.id, label: target.id === person.id ? "Save for me" : `Save for ${target.displayName}`, url: params.query ?? "" }));
  }
  if (params.scope !== "youtube-follows" && params.scope !== "youtube-channels") return null;
  const levels = homeLevels(person.id);
  return listFollows(person)
    .filter(({ row }) => row.kind === "channel" || params.scope === "youtube-follows")
    .map(({ row, follower }) => {
      const auto = JSON.parse(row.auto) as { keep_latest?: number | null; remove_watched?: boolean };
      return { id: row.id, label: `${followName(row)} (${follower?.displayName ?? "no one"})`, state: followStateText(row), checking: !row.paused, remove_watched: auto.remove_watched === true, latest_only: auto.keep_latest != null, home_shown: !levels[row.id]?.hidden, home_newest: levels[row.id]?.newest === true };
    });
});
