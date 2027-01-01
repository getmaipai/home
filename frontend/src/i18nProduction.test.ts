// The app as it ships: with NODE_ENV=production Lingui sets no message compiler of its own, so a message whose id is only known at run time
// (the `t(message, values)` wrappers) showed its braces ("Saved key: {hint}"). Run in a separate process, as the build is.
import { join } from "node:path";
import { expect, test } from "bun:test";

test("a run-time message gets its values filled in production", async () => {
  // The catalogs are stood in for by an empty one: a run-time id is in no catalog, which is the case under test.
  const script = `Bun.plugin({ name: "po", setup(b) { b.onLoad({ filter: /\\.po$/ }, () => ({ contents: "export const messages = {};", loader: "js" })); } });
    const { i18n } = await import("@/i18n"); const message = "Saved key: {hint}"; console.log(i18n._({ id: message, message, values: { hint: "sk-1234" } }));`;
  const run = Bun.spawn([process.execPath, "-e", script], { cwd: join(import.meta.dir, ".."), env: { ...process.env, NODE_ENV: "production" }, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text()]);
  expect(err + out).toContain("Saved key: sk-1234");
}, 30_000);
