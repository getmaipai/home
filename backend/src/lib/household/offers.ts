// HOUSEHOLD-TOOLS-00: the offer rows of the household tools, kept apart from the tool modules on purpose. The offer registry
// (projects/tool.ts) is built when that file loads; if it imported the tool modules, a module that loads `lib/household` first
// would find the registry half built (an import cycle through settings). This file has no imports, so it can never be in a cycle.
// household/registry.test.ts proves the rows match HOUSEHOLD_TOOLS exactly.
export const HOUSEHOLD_OFFERS: readonly { id: string; benchRow: string }[] = [
  { id: "photos", benchRow: "photos-tool" },
  { id: "media", benchRow: "media-tool" },
  { id: "camera_events", benchRow: "camera-events-tool" },
  { id: "family_files", benchRow: "family-files-tool" },
  { id: "places", benchRow: "places-tool" },
  { id: "printer", benchRow: "printer-tool" },
  { id: "storage", benchRow: "storage-tool" },
  { id: "money", benchRow: "money-tool" },
];
