import { i18n } from "@lingui/core";
import { Player } from "@maipai/ui/src/primitives/Player";
import { Button } from "@maipai/ui/src/ui/button";
import { Slider } from "@maipai/ui/src/ui/slider";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { getIcon } from "@maipai/ui/src/icons";
import type { PendingTrack } from "./musicHandoff";

const icon = (name: string) => { const One = getIcon(name); return <One aria-hidden="true" />; };
const noop = () => {};

/** One disabled icon button, labeled like the playing bar's own. */
function Off({ label, name }: { label: string; name: string }) {
  return <Button type="button" variant="ghost" size="icon" disabled aria-label={label} title={label}>{icon(name)}</Button>;
}

/** The mini player while the clicked song loads: the playing bar's own kit Player (`mini`, docked) fed with the pressed row's art, title and
 * artist line, the same controls the playing bar draws (transport, like, seek, shuffle, repeat, queue, volume, speed, download, shortcuts) all
 * disabled, and the kit's indeterminate loading line. The press feels instant, and the bar keeps its place and shape when the real track arrives. */
export function MusicPendingBar({ pending }: { pending: PendingTrack }) {
  const phone = useIsPhoneLayout();
  return (
    <Player kind="audio" layout="mini" placement="dock" loading title={pending.title} onNext={noop} onClose={noop} {...(phone ? {} : { onPrevious: noop })}
      {...(pending.subtitle ? { subtitle: pending.subtitle } : {}) } {...(pending.artworkUrl ? { poster: pending.artworkUrl } : {})}
      actionsSlot={<>
        <Off label={i18n._({ id: "Like", message: "Like" })} name="heart" />
        <span className="hidden lg:contents">
          <span className="flex items-center gap-2 pe-2 text-supporting tabular-nums text-muted-foreground">
            <span>0:00</span>
            <span className="w-24 lg:w-48 xl:w-72"><Slider aria-label={i18n._({ id: "Seek", message: "Seek" })} min={0} max={1} step={1} value={[0]} disabled /></span>
            <span>0:00</span>
          </span>
          <Off label={i18n._({ id: "Shuffle", message: "Shuffle" })} name="shuffle" />
          <Off label={i18n._({ id: "Repeat off", message: "Repeat off" })} name="repeat" />
          <Off label={i18n._({ id: "Queue", message: "Queue" })} name="list-music" />
          <span className="flex items-center">
            <Off label={i18n._({ id: "Mute", message: "Mute" })} name="volume-2" />
            <span className="w-20 max-xl:hidden"><Slider aria-label={i18n._({ id: "Volume", message: "Volume" })} min={0} max={100} step={1} value={[100]} disabled /></span>
          </span>
          <span className="max-lg:hidden"><Button type="button" variant="ghost" size="sm" disabled aria-label={i18n._({ id: "Playback speed", message: "Playback speed" })} title={i18n._({ id: "Playback speed", message: "Playback speed" })}>1x</Button></span>
          <span className="max-lg:hidden"><Off label={i18n._({ id: "Download", message: "Download" })} name="download" /></span>
          <span className="max-xl:hidden"><Off label={i18n._({ id: "Shortcuts", message: "Shortcuts" })} name="keyboard" /></span>
        </span>
      </>} />
  );
}
