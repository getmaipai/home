/** Model-neutral, plain-language block-out guide for one planned film shot. */
export interface WhiteboxShot {
  camera_position?: string;
  subject_box?: string;
  depth_layers?: string;
  horizon_height?: string;
}

const CAMERA: Record<string, string> = {
  front: "camera in front of the scene",
  left: "camera to the left of the scene",
  right: "camera to the right of the scene",
  high: "camera above the scene, angled down",
  low: "camera low, angled up",
  overhead: "camera directly above the scene",
};
const SUBJECT: Record<string, string> = {
  left: "subject box on the left",
  centre: "subject box in the centre",
  right: "subject box on the right",
};
const DEPTH: Record<string, string> = {
  "foreground-and-background": "foreground and background layers",
  "foreground-middle-and-background": "foreground, middle and background layers",
  "middle-and-background": "middle and background layers",
};
const HORIZON: Record<string, string> = {
  low: "low horizon",
  middle: "horizon at mid-frame",
  high: "high horizon",
  "not-visible": "horizon outside the frame",
};

export function whiteboxGuide(shot: WhiteboxShot): string {
  const parts = [
    shot.camera_position && CAMERA[shot.camera_position],
    shot.subject_box && SUBJECT[shot.subject_box],
    shot.depth_layers && DEPTH[shot.depth_layers],
    shot.horizon_height && HORIZON[shot.horizon_height],
  ].filter((part): part is string => !!part);
  return parts.length ? `Block-out: ${parts.join("; ")}.` : "";
}
