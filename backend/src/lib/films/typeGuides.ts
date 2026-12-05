// What a finished clip of each film type must look like, and what it must not do: the clip engine gets both in plain words
// (a positive look paragraph and an "Avoid" list), the way the leaders prompt a talking head. Model-neutral wording only.
export interface FilmTypeGuide { look: string; avoid: string }

const GUIDES: Record<string, FilmTypeGuide> = {
  "talking-head": {
    look: "A photorealistic talking-head video: one person sitting upright and facing the camera as in a one-on-one conversation. A centered, chest-up portrait with the whole head visible and space above it, the camera at eye level and locked off. Soft, even studio light on the face against a simple, neutral background. The person speaks naturally with steady eye contact; mouth and jaw follow the speech, with occasional blinks, subtle eyebrow movement, slight nods, gentle expressions and natural breathing. Movement is restrained, believable and continuous; appearance, position, light and background stay the same throughout.",
    avoid: "camera movement, pan, tilt, shake or zoom; looking away or off-screen; hand gestures or large body movement; exaggerated mouth, emotion or expression; any change of face, clothing, hair or body; unnatural teeth, distorted lips or facial warping; background movement, light changes, extra objects or people; text, subtitles, logos, transitions or effects; jitter, flicker, robotic or sudden movement; cropping any part of the head",
  },
  "doorbell-camera": {
    look: "A photorealistic residential video doorbell recording. The camera is mounted vertically on the exterior wall immediately beside the front door, about four feet above the porch floor, its lens facing straight outward toward approaching visitors, the front walkway, lawn and street, perpendicular to the front door's surface and not sideways across it. The viewer sees exactly what a Ring-style video doorbell captures: the front door is behind or beside the camera, outside the main field of view, and at most a small sliver of doorframe or exterior wall appears at the extreme edge. Authentic wide-angle security-camera perspective, natural daylight, realistic movement and fixed framing.",
    avoid: "a video looking at a front door; filming from inside the house or through an open doorway; the doorbell itself in view; the camera facing sideways across the doorway; a third-person view showing the visitor and the door together; any visible interior of the house; camera movement, zooming, tracking or angle changes; cinematic effects, background blur or dramatic lighting; scene transitions, distorted anatomy, disappearing objects or artificial overlays",
  },
};

/** The guide of a film type, or null when the type has none. */
export function filmTypeGuide(preset: string | undefined): FilmTypeGuide | null {
  return (preset && GUIDES[preset]) || null;
}

/** The clip prompt: the motion and line as before, then the type's look paragraph and its Avoid list. */
export function clipPrompt(base: string, guide: FilmTypeGuide | null | undefined): string {
  return guide ? `${base} ${guide.look} Avoid: ${guide.avoid}.` : base;
}
