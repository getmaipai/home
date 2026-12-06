import { i18n } from "@lingui/core";
import { Player } from "@maipai/ui/src/primitives/Player";
import { Button } from "@maipai/ui/src/ui/button";
import { Slider } from "@maipai/ui/src/ui/slider";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { getIcon } from "@maipai/ui/src/icons";
import type { PendingTrack } from "./musicHandoff";

const icon = (name: string) => { const One = getIcon(name); return <One aria-hidden="true" />; };
const noop = () => {};

/** The mini player while the clicked song loads: the playing bar's own kit Player (`mini`, docked) fed with the pressed row's art, title and
 * artist line, its transport, like, queue and volume drawn but disabled, and the kit's indeterminate loading line. The press feels instant,
 * and the bar keeps its place and shape when the real track arrives. */
export function MusicPendingBar({ pending }: { pending: PendingTrack }) {
  const phone = useIsPhoneLayout();
  const label = (id: string) => i18n._({ id, message: id });
  return (
    <Player kind="audio" layout="mini" placement="dock" loading title={pending.title} onNext={noop} {...(phone ? {} : { onPrevious: noop })}
      {...(pending.subtitle ? { subtitle: pending.subtitle } : {})} {...(pending.artworkUrl ? { poster: pending.artworkUrl } : {})}
      onExpand={noop}
      actionsSlot={<>
        <Button type="button" variant="ghost" size="icon" disabled aria-label={label("Like")} title={label("Like")}>{icon("heart")}</Button>
        <span className="hidden lg:contents">
          <Button type="button" variant="ghost" size="icon" disabled aria-label={label("Queue")} title={label("Queue")}>{icon("list-music")}</Button>
          <span className="flex items-center">
            <Button type="button" variant="ghost" size="icon" disabled aria-label={label("Mute")}>{icon("volume-2")}</Button>
            <span className="w-20 max-xl:hidden"><Slider aria-label={label("Volume")} min={0} max={100} step={1} value={[100]} disabled /></span>
          </span>
        </span>
      </>} />
  );
}
