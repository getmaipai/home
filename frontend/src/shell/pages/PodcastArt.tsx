import { useEffect, type RefObject } from "react";
import { SafeImage } from "@maipai/ui/src/primitives/SafeImage";
import { cn } from "@maipai/ui/src/utils";

/** Show or episode art. Without art, or when it fails to load, a calm tinted tile with the show's first letter (never a cartoon picture). */
export function PodcastArt({ src, title, className }: { src?: string | null; title: string; className?: string }) {
  return <SafeImage src={src} alt="" kind="music" tintSeed={title} initialOnly className={cn("aspect-square rounded-xl object-cover", className)} />;
}

/** Tints an element from the average colour of an image, sampled once: a soft top-to-background wash set on the element itself.
 * Until sampled, and on any failure, the element keeps its own (muted) gradient. */
export function useArtTint(src: string | null | undefined, target: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = target.current;
    if (!src || !element || typeof document === "undefined") return;
    let live = true;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 8;
        canvas.height = 8;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return;
        context.drawImage(image, 0, 0, 8, 8);
        const { data } = context.getImageData(0, 0, 8, 8);
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < data.length; i += 4) { r += data[i]!; g += data[i + 1]!; b += data[i + 2]!; }
        const n = (data.length / 4) * 255;
        if (live) element.style.backgroundImage = `linear-gradient(to bottom, color-mix(in oklab, color(srgb ${r / n} ${g / n} ${b / n}) 40%, var(--background)), var(--background))`;
      } catch { /* a tainted canvas: keep the muted gradient */ }
    };
    image.src = src;
    return () => { live = false; element.style.backgroundImage = ""; };
  }, [src, target]);
}
