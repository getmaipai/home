// Its own file so a reader of the pins never loads the room survey, which reaches face recognition (VISION-02c).
/** The fingerprint model the Stack pins (modelCatalog.ts, image-tool-dinov2-base). Vectors are only compared when this matches. */
export const PLACE_MODEL_ID = "image-tool-dinov2-base";
export const PLACE_MODEL_SHA256 = "320d1012a6fc65b101fc85ca30ee7a47b2e4f6a2e8bd78fb9d7036def0e30cb0";
