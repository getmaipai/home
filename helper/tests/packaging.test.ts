// Builds the installers into a throwaway folder and looks inside them. Nothing is installed.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { arArchive, buildLinux, buildMacos } from "../packaging/build";

const out = mkdtempSync(join(tmpdir(), "mph-pack-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));
const lines = (argv: string[]): string[] => Bun.spawnSync(argv).stdout.toString().trim().split("\n");
const packaged = (name: string): string => readFileSync(join(import.meta.dir, "../packaging", name), "utf8");

describe("Linux", () => {
  test("a tarball and a .deb with the helper, a user service, and an AppArmor profile nothing installs", () => {
    const { tarball, deb } = buildLinux(out, "arm64");
    const inside = lines(["tar", "-tzf", tarball]).map((l) => l.split("/")[1]).filter(Boolean).sort();
    expect(inside).toEqual(["README.md", "install.sh", "maipai-bwrap.apparmor", "maipai-helper", "maipai-helper.service", "uninstall.sh"]);
    const bytes = readFileSync(deb);
    expect(bytes.subarray(0, 21).toString()).toBe("!<arch>\ndebian-binary");
    expect(bytes.includes("control.tar.gz")).toBe(true);
    expect(bytes.includes("data.tar.gz")).toBe(true);
  }, 120_000);
  test("the service and install script change no system setting", () => {
    expect(packaged("linux/maipai-helper.service")).toContain("connect --service");
    expect(packaged("linux/install.sh")).not.toContain("sudo install");
    expect(packaged("linux/install.sh")).not.toContain("apparmor");
  });
  test("an odd-sized member is padded, as ar requires", () => {
    expect(arArchive([{ name: "a", data: Buffer.from("x") }]).length).toBe(8 + 60 + 2);
  });
});

describe.skipIf(process.platform !== "darwin")("macOS", () => {
  test("an unsigned .pkg with the helper, its stop button, a LaunchAgent and an uninstall script, and no install script", () => {
    const file = buildMacos(out);
    const payload = lines(["/usr/sbin/pkgutil", "--payload-files", file]);
    for (const path of ["libexec/maipai-helper/maipai-helper", "libexec/maipai-helper/maipai-indicator", "libexec/maipai-helper/maipai-desktop-tool", "libexec/maipai-helper/uninstall.sh", "bin/maipai-helper", "LaunchAgents/com.maipai.helper.plist"]) expect(payload.some((p) => p.endsWith(path))).toBe(true);
    const expanded = join(out, "expanded");
    expect(Bun.spawnSync(["/usr/sbin/pkgutil", "--expand", file, expanded]).exitCode).toBe(0);
    expect(lines(["/bin/ls", expanded])).not.toContain("Scripts");
    expect(Bun.spawnSync(["/usr/sbin/pkgutil", "--check-signature", file]).stdout.toString()).toContain("no signature");
  }, 180_000);
});
