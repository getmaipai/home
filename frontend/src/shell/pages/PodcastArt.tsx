import { useEffect, useState } from "react";
import { cn } from "@maipai/ui/src/utils";

/** A stable hue (0 to 359) from a text, so the same show always gets the same calm tint. */
export function hueOf(text: string): number {
  let hash = 0;
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 360;
}

/** The first letter or digit of a title, upper case, for the fallback tile. */
export function initialOf(title: string): string {
  const match = title.trim().match(/[\p{L}\p{N}]/u);
  return match ? match[0].toLocaleUpperCase() : "?";
}

/** Show or episode art. Without art, or when it fails to load, a calm tinted tile with the show's first letter (never a cartoon picture). */
export function PodcastArt({ src, title, className }: { src?: string | null; title: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (src && !failed) return <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className={cn("aspect-square rounded-xl object-cover", className)} />;
  const hue = hueOf(title);
  return <span aria-hidden="true" data-slot="podcast-art-fallback" className={cn("grid aspect-square place-items-center rounded-xl text-3xl font-semibold text-foreground/70", className)} style={{ background: `linear-gradient(160deg, oklch(0.86 0.05 ${hue}), oklch(0.74 0.07 ${(hue + 24) % 360}))` }}>{initialOf(title)}</span>;
}

/** Samples the average colour of an image once, for a tinted header. Null until known, and on any failure (the caller falls back to the muted gradient). */
export function useArtTint(src?: string | null): string | null {
  const [tint, setTint] = useState<string | null>(null);
  useEffect(() => {
    setTint(null);
    if (!src || typeof document === "undefined") return;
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
        const n = data.length / 4;
        if (live) setTint(`rgb(${Math.round(r / n)} ${Math.round(g / n)} ${Math.round(b / n)})`);
      } catch { /* a tainted canvas: keep the fallback */ }
    };
    image.src = src;
    return () => { live = false; };
  }, [src]);
  return tint;
}
