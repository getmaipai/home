// A visually hidden ("sr-only") box is not an overlap a person can see. This is the one definition the a11y capture uses to exempt it.
// It must stay a self-contained function: the capture sends its source into the page.
export interface BoxInfo { width: number; height: number; overflow: string; clip: string; clipPath: string; focused: boolean }

export function isVisuallyHiddenBox(box: BoxInfo): boolean {
  if (box.focused) return false; // a focused skip link is visible, so it is judged like any other text
  if (box.width > 1 || box.height > 1) return false;
  if (box.overflow === "visible") return false;
  const rectClip = /^rect\(\s*0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\s*\)$/.test(box.clip.trim());
  const insetClip = /^inset\(\s*(50%|100%)/.test(box.clipPath.trim());
  return rectClip || insetClip;
}
