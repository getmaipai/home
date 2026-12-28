// R17 on a paired computer: what the helper refuses and what its sandbox lets a session reach. Folders are temp folders; the real sandbox cases need macOS
// `sandbox-exec` and are skipped where it is missing (the refusal cases beside them need no sandbox). Home's side of the guard (the `protected` list it sends)
// is backend/tests/accept/code_local_r17_fence.test.ts; the helper's run-frame refusal (`hub_data_refused`) is helper.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { allowFolder, resolveFolder, touches } from "../src/folders";
import { openState } from "../src/state";
import { findSandbox, sandboxArgv, sandboxProfile, type Box } from "../src/sandbox";

const temps: string[] = [];
const temp = (name: string): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), `mph-fence-${name}-`))); temps.push(d); return d; };
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

/** A layout like a hub's own computer: <top>/data is Home's data, <top>/work/proj is a project, <top>/other is a stranger's folder. */
function layout() {
  const top = temp("top"); const data = join(top, "data"); const proj = join(top, "work", "proj"); const other = join(top, "other");
  for (const d of [data, proj, other]) mkdirSync(d, { recursive: true });
  return { top, data, proj, other };
}

describe("the hub-data guard (touches)", () => {
  test("a folder that is, holds or sits inside Home's data is refused; a stranger's folder is not", () => {
    const { top, data, proj, other } = layout();
    mkdirSync(join(data, "coding"), { recursive: true });
    expect(touches(data, [data])).toBe(true);
    expect(touches(join(data, "coding"), [data])).toBe(true); // inside Home's data
    expect(touches(top, [data])).toBe(true); // above it: a grant of the parent would read it
    expect(touches(proj, [data])).toBe(false); expect(touches(other, [data])).toBe(false);
  });
  test("a link to Home's data, or a path through `..`, is the same folder", () => {
    const { top, data, other } = layout();
    const link = join(top, "shortcut"); symlinkSync(data, link);
    expect(touches(data, [link])).toBe(true); // the protected path given as a link
    expect(touches(data, [`${other}/../data`])).toBe(true); // given through ..
    expect(touches(other, [link, `${other}/../data`])).toBe(false);
  });
});

describe("the allow list refuses a way round", () => {
  test("a link anywhere in the path is refused, and a `..` path lands on the real folder, which the guard then names", () => {
    const { top, data, proj } = layout();
    const state = openState(temp("state"));
    const link = join(top, "work", "sneaky"); symlinkSync(data, link);
    expect(() => allowFolder(state, link)).toThrow(/link/);
    expect(() => allowFolder(state, join(link, "coding"))).toThrow(/link/);
    const walked = allowFolder(state, `${proj}/../../data`, "viaDots");
    expect(walked.path).toBe(data); // the .. is folded away before anything is stored
    expect(touches(resolveFolder(state, "viaDots")!, [data])).toBe(true);
  });
  test("a folder that later becomes a link is no longer served, by name or by path", () => {
    const { data, proj } = layout();
    const state = openState(temp("state"));
    allowFolder(state, proj, "proj"); expect(resolveFolder(state, "proj")).toBe(proj);
    rmSync(proj, { recursive: true }); symlinkSync(data, proj);
    expect(resolveFolder(state, "proj")).toBeNull();
    expect(resolveFolder(state, "../data")).toBeNull(); expect(resolveFolder(state, 42)).toBeNull();
  });
  test("the home folder and the helper's own folder cannot be granted, in plain words", () => {
    const state = openState(temp("state"));
    expect(() => allowFolder(state, homedir())).toThrow(/whole home folder/);
    expect(() => allowFolder(state, state.dir)).toThrow(/helper's own files/);
  });
});

describe("the sandbox profile reaches the folder and its scratch, not above them", () => {
  const box = (over: Partial<Box> = {}): Box => ({ tool: "/usr/bin/sandbox-exec", folder: "/tmp-fence/work/proj", scratch: "/tmp-fence/run/s1", agent: "/tmp-fence/agent/pi", hubPort: 4321, ...over });
  test("the parent of the folder and the home folder are never readable subpaths; only their names are, so the folder can be found", () => {
    const profile = sandboxProfile(box());
    expect(profile).not.toContain('(subpath "/tmp-fence/work")'); expect(profile).not.toContain('(subpath "/tmp-fence")'); expect(profile).not.toContain(`(subpath "${homedir()}")`);
    expect(profile).toContain('(literal "/tmp-fence/work")'); // metadata only
    expect(profile).toContain('(allow file-read* file-write* (subpath "/tmp-fence/work/proj") (subpath "/tmp-fence/run/s1"))');
    expect(profile).toContain('(allow network-outbound (remote ip "localhost:4321"))');
  });
  test("look only: the folder is read, never written", () => {
    const profile = sandboxProfile(box({ readOnly: true }));
    expect(profile).toContain('(allow file-read* file-write* (subpath "/tmp-fence/run/s1"))');
    expect(profile).not.toContain('file-write* (subpath "/tmp-fence/work/proj")');
  });
});

describe.skipIf(!findSandbox())("a real sandbox", () => {
  const run = (b: Box, argv: string[]): number => Bun.spawnSync(sandboxArgv(b, argv), { cwd: b.folder, env: {}, stdout: "ignore", stderr: "ignore", timeout: 10_000 }).exitCode ?? 1;
  test("the granted folder reads; a file above it, a `..` path, a link out and the data folder do not", () => {
    const { top, data, proj } = layout(); const scratch = temp("scratch");
    writeFileSync(join(proj, "mine.txt"), "mine"); writeFileSync(join(top, "work", "above.txt"), "above"); writeFileSync(join(data, "hub.db"), "secret");
    symlinkSync(join(data, "hub.db"), join(proj, "out-link")); symlinkSync(join(top, "work", "above.txt"), join(proj, "up-link"));
    const b: Box = { tool: findSandbox()!, folder: proj, scratch, agent: "/usr/bin/true", hubPort: 9 };
    expect(run(b, ["/bin/cat", join(proj, "mine.txt")])).toBe(0); // the control: without it a refusal below proves nothing
    expect(run(b, ["/bin/cat", join(top, "work", "above.txt")])).not.toBe(0);
    expect(run(b, ["/bin/cat", `${proj}/../above.txt`])).not.toBe(0);
    expect(run(b, ["/bin/cat", join(proj, "up-link")])).not.toBe(0);
    expect(run(b, ["/bin/cat", join(proj, "out-link")])).not.toBe(0);
    expect(run(b, ["/bin/cat", join(data, "hub.db")])).not.toBe(0);
    expect(dirname(proj)).toBe(join(top, "work"));
  });
});
