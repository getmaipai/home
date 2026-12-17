#!/usr/bin/env bun
// The installers (docs/plans/computer-grants-2026-12-16.md, "Installer"). They only build files: nothing is installed, loaded or changed on the
// machine that runs this. Everything is unsigned (the owner chose unsigned for now).
//   bun helper/packaging/build.ts [--out helper/dist] [macos] [linux-arm64] [linux-x64]
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import pkg from "../package.json";

const here = import.meta.dir;
const source = join(here, "..");

function sh(argv: string[], cwd = source): void {
  const run = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, COPYFILE_DISABLE: "1" } });
  if (run.exitCode !== 0) throw new Error(`${argv[0]} failed. ${run.stderr.toString().trim() || run.stdout.toString().trim()} Fix that, then build again.`);
}
const put = (from: string, to: string, mode = 0o644): void => { copyFileSync(from, to); chmodSync(to, mode); };
const compile = (target: string, out: string): void => sh([process.execPath, "build", "--compile", `--target=${target}`, join(source, "src/cli.ts"), "--outfile", out]);
const fresh = (dir: string): string => { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }); return dir; };
const tree = (root: string, ...parts: string[]): string => { const dir = join(root, ...parts); mkdirSync(dir, { recursive: true }); return dir; };

export function buildMacos(out: string): string {
  if (process.platform !== "darwin") throw new Error("The Mac installer is built on a Mac. Run this there.");
  const root = fresh(join(out, "stage-macos"));
  const libexec = tree(root, "usr/local/libexec/maipai-helper");
  compile("bun-darwin-arm64", join(libexec, "maipai-helper"));
  sh(["/usr/bin/swiftc", "-O", join(source, "indicator/Indicator.swift"), "-o", join(libexec, "maipai-indicator")]);
  sh(["/usr/bin/swiftc", "-O", join(source, "desktop/Desktop.swift"), "-o", join(libexec, "maipai-desktop-tool")]);
  put(join(here, "macos/uninstall.sh"), join(libexec, "uninstall.sh"), 0o755);
  symlinkSync("../libexec/maipai-helper/maipai-helper", join(tree(root, "usr/local/bin"), "maipai-helper"));
  put(join(here, "macos/com.maipai.helper.plist"), join(tree(root, "Library/LaunchAgents"), "com.maipai.helper.plist"));
  const file = join(out, `maipai-helper-${pkg.version}-macos-arm64.pkg`);
  sh(["/usr/bin/pkgbuild", "--root", root, "--identifier", "com.maipai.helper", "--version", pkg.version, "--install-location", "/", "--ownership", "recommended", file]);
  rmSync(root, { recursive: true, force: true });
  return file;
}

/** A Debian package is an `ar` archive of three members; macOS has no dpkg-deb, and its `ar` writes another dialect. */
export function arArchive(members: { name: string; data: Uint8Array }[]): Buffer {
  const parts: Buffer[] = [Buffer.from("!<arch>\n")];
  for (const { name, data } of members) {
    const field = (value: string, width: number) => value.padEnd(width);
    parts.push(Buffer.from(`${field(name, 16)}${field("0", 12)}${field("0", 6)}${field("0", 6)}${field("100644", 8)}${field(String(data.length), 10)}\`\n`), Buffer.from(data));
    if (data.length % 2) parts.push(Buffer.from("\n"));
  }
  return Buffer.concat(parts);
}

/** Owned by root in the archive, whoever built it. */
function tar(file: string, dir: string, names: string[]): void {
  const owner = process.platform === "darwin" ? ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root", "--no-xattrs", "--format", "gnutar"] : ["--owner=0", "--group=0"];
  sh(["tar", ...owner, "-czf", file, "-C", dir, ...names]);
}

export function buildLinux(out: string, arch: "arm64" | "x64"): { tarball: string; deb: string } {
  const stage = fresh(join(out, `stage-linux-${arch}`));
  const binary = join(stage, "maipai-helper");
  compile(`bun-linux-${arch}`, binary);
  const unit = readFileSync(join(here, "linux/maipai-helper.service"), "utf8");

  const name = `maipai-helper-${pkg.version}-linux-${arch}`;
  const bundle = tree(stage, "tar", name);
  put(binary, join(bundle, "maipai-helper"), 0o755);
  writeFileSync(join(bundle, "maipai-helper.service"), unit.replace("@BIN@", "%h/.local/bin/maipai-helper"));
  for (const file of ["install.sh", "uninstall.sh"]) put(join(here, "linux", file), join(bundle, file), 0o755);
  put(join(here, "linux/maipai-bwrap.apparmor"), join(bundle, "maipai-bwrap.apparmor"));
  put(join(here, "linux/README.md"), join(bundle, "README.md"));
  const tarball = join(out, `${name}.tar.gz`);
  tar(tarball, join(stage, "tar"), [name]);

  const data = tree(stage, "data");
  put(binary, join(tree(data, "usr/bin"), "maipai-helper"), 0o755);
  writeFileSync(join(tree(data, "usr/lib/systemd/user"), "maipai-helper.service"), unit.replace("@BIN@", "/usr/bin/maipai-helper"));
  put(join(here, "linux/README.md"), join(tree(data, "usr/share/doc/maipai-helper"), "README.md"));
  put(join(here, "linux/maipai-bwrap.apparmor"), join(tree(data, "usr/share/maipai-helper"), "maipai-bwrap.apparmor"));
  const control = tree(stage, "control");
  const debArch = arch === "x64" ? "amd64" : "arm64";
  writeFileSync(join(control, "control"), `Package: maipai-helper\nVersion: ${pkg.version}\nArchitecture: ${debArch}\nMaintainer: MaiPai <noreply@example.com>\nDepends: bubblewrap\nRecommends: git\nSection: utils\nPriority: optional\nDescription: MaiPai computer helper\n Lets the coding agent on your MaiPai hub work on this computer, inside a sandbox.\n`);
  const controlTar = join(stage, "control.tar.gz"), dataTar = join(stage, "data.tar.gz");
  tar(controlTar, control, ["./control"]);
  tar(dataTar, data, ["./usr"]);
  const deb = join(out, `maipai-helper_${pkg.version}_${debArch}.deb`);
  writeFileSync(deb, arArchive([{ name: "debian-binary", data: Buffer.from("2.0\n") }, { name: "control.tar.gz", data: readFileSync(controlTar) }, { name: "data.tar.gz", data: readFileSync(dataTar) }]));
  rmSync(stage, { recursive: true, force: true });
  return { tarball, deb };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  const out = resolve(at >= 0 ? args.splice(at, 2)[1]! : join(source, "dist"));
  mkdirSync(out, { recursive: true });
  const wanted = args.length ? args : [...(process.platform === "darwin" ? ["macos"] : []), "linux-arm64", "linux-x64"];
  for (const one of wanted) {
    if (one === "macos") console.log(buildMacos(out));
    else if (one === "linux-arm64" || one === "linux-x64") console.log(Object.values(buildLinux(out, one === "linux-x64" ? "x64" : "arm64")).join("\n"));
    else throw new Error(`Unknown target ${one}. Use macos, linux-arm64 or linux-x64.`);
  }
}
