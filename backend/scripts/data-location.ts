// DATA-LOCATION-03b: the command line around describeFolder. Four commands,
// one file, so the installer, the uninstaller and a person at a terminal all
// read the same answers from the same code:
//   check [layout.json]     per class placement refusals and warnings
//   describe <path>         what one folder holds, in plain words
//   classes                 Home's data class list
//   show [layout.json]      every class and the folder it resolves to
import { existsSync, readFileSync } from "node:fs";
import { DATA_CLASSES } from "../src/lib/dataClasses";
import { describeFolder } from "../src/lib/dataLocation";
import { classDir } from "../src/lib/paths";

const [command, ...rest] = process.argv.slice(2);

function usage(): never {
  console.error("Usage: bun backend/scripts/data-location.ts check|describe|classes|show [path or layout.json]");
  process.exit(2);
}

/** Sizes in the shape `du -h` prints, because that is what a person reading
 * this output next to an uninstall listing already knows. */
function humanSize(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  while (exponent < units.length - 1 && bytes / 1024 ** (exponent + 1) >= 1) exponent += 1;
  const value = bytes / 1024 ** exponent;
  return `${Number.isInteger(value) ? value : value.toFixed(1)} ${units[exponent]}`;
}

/** The layout map the placement check and `show` both work from: every class
 * at its resolved folder, then any override from a layout file on top. */
function layoutWithOverrides(layoutFile?: string): Record<string, string> {
  const layout: Record<string, string> = Object.fromEntries(DATA_CLASSES.map((item) => [item.id, classDir(item.id)]));
  if (!layoutFile) return layout;
  try {
    return { ...layout, ...(JSON.parse(readFileSync(layoutFile, "utf8")) as Record<string, string>) };
  } catch (error) {
    console.error(`Could not read layout: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

const SENSITIVE_WORDS: Record<"personal" | "biometric" | "keys", string> = {
  personal: "personal files",
  biometric: "biometric data such as voice samples and face prints",
  keys: "keys",
};

function printDescribe(target: string): void {
  const described = describeFolder(target);
  console.log(`Describing ${described.path}`);
  if (!existsSync(described.path)) {
    console.log("Exists: no - nothing here yet, so there is nothing to keep or delete.");
    return;
  }
  console.log("Exists: yes");
  console.log(`Size: ${humanSize(described.totalBytes)} across ${described.fileCount} ${described.fileCount === 1 ? "file" : "files"}`);
  console.log(`Newest file: ${described.newestMtime === null ? "none" : new Date(described.newestMtime).toISOString()}`);

  if (described.markers.length === 0) {
    console.log("Markers: none found - no MaiPai folder marker at the top or in any subfolder.");
  } else {
    const listed = described.markers.map((entry) => {
      const where = entry.marker ? `class ${entry.marker.class}` : entry.error ? `unreadable marker (${entry.error})` : "no marker";
      const retired = entry.marker?.retired ? `, retired${entry.marker.retired.movedTo ? ` and moved to ${entry.marker.retired.movedTo}` : ""}` : "";
      return `${where} at depth ${entry.depth} (${entry.path})${retired}`;
    });
    console.log(`Markers: ${listed.join("; ")}`);
  }

  if (described.sensitive.length === 0) {
    console.log("Sensitive classes: none marked.");
  } else {
    console.log("Sensitive classes:");
    for (const entry of described.sensitive) {
      const cls = DATA_CLASSES.find((candidate) => candidate.id === entry.id);
      console.log(`  ${cls?.title ?? entry.id} (${entry.id}): holds ${SENSITIVE_WORDS[entry.sensitive]} - ${cls?.holds ?? "see the class list"}`);
    }
  }

  console.log(`Unknown top-level names: ${described.unknown.length === 0 ? "none" : described.unknown.join(", ")}`);

  const database = described.database;
  if (database === null) {
    console.log("Database: none - no hub.db in this folder, so no household counts to report.");
  } else if ("error" in database) {
    console.log(`Database ${described.path}/hub.db: could not open it - ${database.error}. Check the file before deleting anything.`);
  } else {
    console.log(`Database ${database.file}: household ${database.householdName ?? "(unnamed)"}`);
    for (const table of database.tables) {
      const newest = table.newestAt === null ? "no rows yet" : `newest ${table.newestAt}`;
      console.log(`  ${table.table}: ${table.count} ${table.count === 1 ? "row" : "rows"}, ${newest}`);
    }
  }
}

function printClasses(): void {
  for (const cls of DATA_CLASSES) {
    const location = cls.default.subpath ? `${cls.default.base}/${cls.default.subpath}` : cls.default.base;
    console.log([cls.id, cls.title, cls.level, location, cls.sensitive, cls.durability, cls.rebuild, cls.holds].join("\t"));
  }
}

function printShow(layoutFile?: string): void {
  const layout = layoutWithOverrides(layoutFile);
  for (const cls of DATA_CLASSES) {
    console.log(`${cls.id}\t${layout[cls.id] ?? classDir(cls.id)}`);
  }
}

switch (command) {
  case "check": {
    // Loaded here only: the placement check reaches further into the hub than a describe may.
    const { checkPlacement } = await import("../src/lib/placement");
    const rows = await checkPlacement(layoutWithOverrides(rest[0]), { runAs: process.env.MAIPAI_SERVICE_ACCOUNT });
    for (const item of rows) console.log(`${item.kind.toUpperCase()}\t${item.id}\t${item.text}\tFix: ${item.fix}`);
    if (rows.length === 0) console.log("PASS\tplacement\tAll data folders pass placement checks.");
    break;
  }
  case "describe": {
    const target = rest[0];
    if (!target) {
      console.error("Usage: bun backend/scripts/data-location.ts describe <path>");
      process.exit(2);
    }
    printDescribe(target);
    break;
  }
  case "classes":
    printClasses();
    break;
  case "show":
    printShow(rest[0]);
    break;
  default:
    usage();
}