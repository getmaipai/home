"use client";

import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

// A native placeholder is cut mid-word when the field is narrower than it. A child profile's larger text and large targets leave a phone's field about 75 to 115 px
// between the round attach, mic, voice and send buttons, so the composer asks for its placeholders longest first and keeps the first one that fits whole; the last
// candidate (an empty string) always fits, so no word is ever cut.

const SLACK_PX = 4;

/** The first candidate whose measured width fits `fieldWidth`; the first one when the field has no layout yet (width 0), the last when none fits. */
export function pickFittingPlaceholder(candidates: readonly string[], fieldWidth: number, measure: (text: string) => number): string {
  if (candidates.length === 0) return "";
  if (!(fieldWidth > 0)) return candidates[0]!;
  return candidates.find((text) => measure(text) + SLACK_PX <= fieldWidth) ?? candidates[candidates.length - 1]!;
}

/** Returns a ref for the textarea and the longest candidate placeholder that fits it. */
export function useFittingPlaceholder(candidates: readonly string[]): { ref: RefObject<HTMLTextAreaElement | null>; placeholder: string } {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [state, setState] = useState<{ width: number; font: string }>({ width: 0, font: "" });
  useLayoutEffect(() => {
    const area = ref.current;
    if (!area) return;
    const read = () => {
      const style = getComputedStyle(area);
      const width = area.clientWidth - parseFloat(style.paddingLeft || "0") - parseFloat(style.paddingRight || "0");
      setState((prev) => (prev.width === width && prev.font === style.font ? prev : { width, font: style.font }));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(area);
    return () => observer.disconnect();
  });
  const key = candidates.join("\u0000");
  const placeholder = useMemo(() => {
    const context = state.width > 0 ? document.createElement("canvas").getContext("2d") : null;
    if (context) context.font = state.font;
    return pickFittingPlaceholder(key.split("\u0000"), context ? state.width : 0, (text) => context?.measureText(text).width ?? 0);
  }, [key, state]);
  return { ref, placeholder };
}
