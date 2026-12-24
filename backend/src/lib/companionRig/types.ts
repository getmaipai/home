/** COMP-22: the shapes the instant procedural pack passes between its steps (rig, shapes, idle clip, talking clip, delivery). */
export interface Point { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }

export interface RigInput {
  /** The character's cutout, an RGBA PNG. */
  cutout: Buffer;
  /** The mouth box in the cutout's pixels. */
  mouthBox: Box;
  /** One outline per eye, in the cutout's pixels. */
  eyes: Point[][];
  /** The face height in pixels; four mouth-box heights when absent. */
  faceHeight?: number;
}

export interface RigEye {
  outline: Point[];
  center: Point;
  /** One byte per pixel of the frame (w * h), 255 inside the eyeball, 0 elsewhere. */
  mask: Buffer;
}

export interface Rig {
  frame: { w: number; h: number };
  mouth: { box: Box; /** The rest mouth line as points left to right. */ curve: Point[] };
  eyes: RigEye[];
  neckY: number;
  faceHeight: number;
  /** The cutout the rig was built from (the same RGBA PNG), so later steps need nothing else. Added to the agreed shape. */
  cutout: Buffer;
}
