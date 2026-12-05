// What a finished clip of each film type must look like, and what it must not do: the clip engine gets both in plain words
// (a positive look paragraph and an "Avoid" list), the way the leaders prompt a talking head. Model-neutral wording only.
export interface FilmTypeGuide { look: string; avoid: string }

const GUIDES: Record<string, FilmTypeGuide> = {
  "talking-head": {
    look: "A photorealistic talking-head video: one person sitting upright and facing the camera as in a one-on-one conversation. A centered, chest-up portrait with the whole head visible and space above it, the camera at eye level and locked off. Soft, even studio light on the face against a simple, neutral background. The person speaks naturally with steady eye contact; mouth and jaw follow the speech, with occasional blinks, subtle eyebrow movement, slight nods, gentle expressions and natural breathing. Movement is restrained, believable and continuous; appearance, position, light and background stay the same throughout.",
    avoid: "camera movement, pan, tilt, shake or zoom; looking away or off-screen; hand gestures or large body movement; exaggerated mouth, emotion or expression; any change of face, clothing, hair or body; unnatural teeth, distorted lips or facial warping; background movement, light changes, extra objects or people; text, subtitles, logos, transitions or effects; jitter, flicker, robotic or sudden movement; cropping any part of the head",
  },
  "doorbell-camera": {
    look: "A fixed, very wide fisheye doorbell-camera recording from a camera on the wall at the side of the front door, looking out and slightly across the porch steps, railings, walkway, driveway and yard, in daylight with a compressed security-camera look.",
    avoid: "showing the door, the door frame or the doorbell; a view from the centre of the door; any camera movement, zoom or change of angle; close-ups; music",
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
