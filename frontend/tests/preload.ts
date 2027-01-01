// Registers a real DOM (happy-dom) for `bun test`, the same shape
// backend/tests/preload.ts uses for its own test-only setup. Needed for
// @testing-library/react component tests (kit/settings/SettingField.test.tsx):
// bun's default test environment has no `document`/`window` at all.
import "./runTemp";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { plugin } from "bun";
import { afterEach, beforeEach, expect, mock } from "bun:test";
import * as matchers from "@testing-library/jest-dom/matchers";

// happy-dom's own ReadableStream/WritableStream/TransformStream are
// incomplete (no real `getReader()`-backed piping) - fine for
// @testing-library/react's DOM needs, but a real streaming library
// (assistant-stream, step 4's chatThreadListAdapter.ts) built against
// the actual web-streams spec breaks the moment GlobalRegistrator
// replaces these globals with happy-dom's versions. Captured before
// registration and restored right after: Bun's own native
// implementations, not happy-dom's, for every test in the suite.
const nativeStreams = {
  ReadableStream: globalThis.ReadableStream,
  WritableStream: globalThis.WritableStream,
  TransformStream: globalThis.TransformStream,
  // pipeTo({signal}) in the native streams (assistant-stream's decoder uses
  // it) rejects happy-dom's AbortSignal, so the pair stays native too.
  AbortController: globalThis.AbortController,
  AbortSignal: globalThis.AbortSignal,
};

GlobalRegistrator.register();
Object.assign(globalThis, nativeStreams);

expect.extend(matchers);

// Image imports in the kit (`import user1 from "./user-1.png"`) resolve to
// the file's path, the way the Vite build does. Bun's own default does the
// same, except that once its transpiler cache is warm a single-file run of a
// test that reaches one of them (ChatPage.test.tsx) parses the PNG's
// bytes as JavaScript and dies at import ("Unexpected", user-1.png:1:1).
// Registering the loader here means the answer no longer depends on what
// the cache happens to hold (FLAKE-195).
plugin({
  name: "image-assets",
  setup(build) {
    build.onLoad({ filter: /\.(png|jpe?g|gif|webp|avif|svg)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)};`,
      loader: "js",
    }));
  },
});

// I18N-F0: `.po` catalogs compile on import in Vite (@lingui/vite-plugin, fallbackLocales applied). Bun has no such loader,
// so tests get the same compile: the catalog's translations plus its fallback chain, as an ES module exporting `messages`.
plugin({
  name: "lingui-po",
  setup(build) {
    build.onLoad({ filter: /\.po$/ }, async (args) => {
      const { createRequire } = await import("node:module");
      const requireFromCli = createRequire(createRequire(import.meta.url).resolve("@lingui/cli"));
      const { makeConfig } = requireFromCli("@lingui/conf");
      const { getCatalogForFile, createCompiledCatalog } = await import("@lingui/cli/api");
      const { default: linguiConfig } = await import("../lingui.config");
      const config = makeConfig({ ...linguiConfig, rootDir: new URL("..", import.meta.url).pathname }, { skipValidation: true });
      const found = getCatalogForFile((await import("node:path")).relative(config.rootDir, args.path), await (await import("@lingui/cli/api")).getCatalogs(config));
      if (!found) throw new Error(`No Lingui catalog matches ${args.path}`);
      const { messages } = await found.catalog.getTranslations(found.locale, { fallbackLocales: config.fallbackLocales, sourceLocale: config.sourceLocale });
      const { source } = createCompiledCatalog(found.locale, messages, { namespace: "es" });
      return { contents: source, loader: "js" };
    });
  },
});

// I18N-F1: components read strings through the global `i18n._`, so every test starts with en-US loaded and active, the same
// state the app has once `@/i18n` is imported. (A test that switches language restores en-US afterwards.)
await import("../src/i18n");
// Testing Library's `waitFor` sees Bun's fake timers and then calls the global `jest`, which Bun gives a test file but not a library module, so
// every `waitFor` under `jest.useFakeTimers()` threw "jest is not defined". (The afterEach below also reads it.)
const { jest: bunJest } = await import("bun:test");
(globalThis as Record<string, unknown>).jest = bunJest;

// getmaipai/home#218: one bun process runs every test file of a shard, so a
// component a test left mounted keeps polling and fetching, and those requests
// land on the next file's global fetch mock (EnginesPage.test.tsx counted 4
// calls it never made). After every test the rendered tree is unmounted.
// Imported here, after the DOM above exists, because the library reads
// `document` when it loads (a static import would be hoisted above the DOM).
const { cleanup } = await import("@testing-library/react");
// One bun process runs every file of a shard, so a test that stubs a timer
// global and restores only some of them breaks every later timer test
// (micStream.test.ts restored setTimeout but not clearTimeout, and the gate
// shard failed 5 timer tests in other files; one file alone passed). The
// natives are captured here; any test that leaves one replaced is failed by
// name, and the global is put back so the damage stops with that test.
const nativeTimers = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
};
const nativeAudioContext = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
let fetchBeforeTest = globalThis.fetch;
let windowFetchBeforeTest = window.fetch;
// Two more things outlive a test in the shared process and changed what later files drew (2026-12-14, both passed alone):
// - Sonner keeps its toasts in module state and replays the active ones to the next Toaster that mounts, so a toast with an
//   Undo button raised in MusicWorkspacePage.test.tsx showed up as two extra buttons on the podcast Categories page.
// - The page address: AdultLockHost.test.tsx moves the document to http://localhost:3000 and nothing moved it back, so the
//   kit Player in chatMusic.test.tsx stopped drawing a song's cover and two tests ran into the 20 s timeout.
// After every test the toasts are dismissed (`dismiss` is captured here, before any file mocks "sonner") and the address goes back to
// what it was before the test's own beforeEach ran (this preload's hooks run first). A file that needs an address sets it in beforeEach.
const dismissToasts = (await import("sonner")).toast.dismiss;
// - window.matchMedia: PersonPages.es.test.tsx stubs it before each test and nothing put it back, so the Library viewer in the next
//   file drew without its "Save as an element" button. It goes back to what it was before the test, the same way as the address.
// - Methods on the DOM prototypes, and the shell's folder-pane flag: a test assigned an inherited scrollIntoView back onto HTMLElement (an
//   own copy that hid a later file's override on Element) and a shell left the flag set; five tests failed only in the full run.
const { setWorkspacePaneOpen } = await import("../src/shell/workspacePaneSignal");
const patchedPrototypes = [Element.prototype, HTMLElement.prototype] as const;
let prototypesBeforeTest: PropertyDescriptorMap[] = [];
let urlBeforeTest = window.location.href;
let matchMediaBeforeTest = window.matchMedia;
let htmlClassBeforeTest = document.documentElement.className;
let bodyClassBeforeTest = document.body.className;
let bodyChildrenBeforeTest: Node[] = [];
let localStorageBeforeTest: Array<[string, string]> = [];
let sessionStorageBeforeTest: Array<[string, string]> = [];
let innerWidthBeforeTest: PropertyDescriptor | undefined;
// TEST-POLLUTION-01: the storage objects themselves, not only their contents (a test that blocks storage with a throwing getter once failed about 100 later tests).
let localStorageDescriptorBeforeTest: PropertyDescriptor | undefined;
let sessionStorageDescriptorBeforeTest: PropertyDescriptor | undefined;
beforeEach(() => {
  fetchBeforeTest = globalThis.fetch;
  windowFetchBeforeTest = window.fetch;
  prototypesBeforeTest = patchedPrototypes.map((proto) => Object.getOwnPropertyDescriptors(proto));
  urlBeforeTest = window.location.href;
  matchMediaBeforeTest = window.matchMedia;
  htmlClassBeforeTest = document.documentElement.className;
  bodyClassBeforeTest = document.body.className;
  bodyChildrenBeforeTest = Array.from(document.body.childNodes);
  localStorageBeforeTest = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((key): key is string => key !== null).map((key) => [key, localStorage.getItem(key) ?? ""]);
  sessionStorageBeforeTest = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)).filter((key): key is string => key !== null).map((key) => [key, sessionStorage.getItem(key) ?? ""]);
  innerWidthBeforeTest = Object.getOwnPropertyDescriptor(window, "innerWidth");
  localStorageDescriptorBeforeTest = Object.getOwnPropertyDescriptor(window, "localStorage");
  sessionStorageDescriptorBeforeTest = Object.getOwnPropertyDescriptor(window, "sessionStorage");
});
afterEach(() => {
  cleanup();
  dismissToasts();
  setWorkspacePaneOpen(false);
  patchedPrototypes.forEach((proto, i) => {
    const before = prototypesBeforeTest[i];
    if (!before) return;
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (!Object.hasOwn(before, key)) { delete (proto as unknown as Record<string, unknown>)[key]; continue; }
      if (Object.getOwnPropertyDescriptor(proto, key)!.value !== before[key]!.value) Object.defineProperty(proto, key, before[key]!);
    }
  });
  // Bun fake timers replace Date as well as timer functions. A test that
  // forgets useRealTimers otherwise leaves the next file running on its clock.
  try { (globalThis as unknown as { jest?: { useRealTimers?: () => void } }).jest?.useRealTimers?.(); } catch { /* test may already have reset timers */ }
  // Tests in this shard share one browser context. Restore persisted browser
  // state to its exact pre-test snapshot without disturbing the next test's setup.
  if (localStorageDescriptorBeforeTest) Object.defineProperty(window, "localStorage", localStorageDescriptorBeforeTest);
  if (sessionStorageDescriptorBeforeTest) Object.defineProperty(window, "sessionStorage", sessionStorageDescriptorBeforeTest);
  try { localStorage.clear(); for (const [key, value] of localStorageBeforeTest) localStorage.setItem(key, value); } catch { /* storage may be blocked by a test */ }
  try { sessionStorage.clear(); for (const [key, value] of sessionStorageBeforeTest) sessionStorage.setItem(key, value); } catch { /* storage may be blocked by a test */ }
  (globalThis as unknown as { AudioContext?: unknown }).AudioContext = nativeAudioContext;
  globalThis.fetch = fetchBeforeTest;
  window.fetch = windowFetchBeforeTest;
  if (innerWidthBeforeTest) Object.defineProperty(window, "innerWidth", innerWidthBeforeTest);
  document.documentElement.className = htmlClassBeforeTest;
  document.body.className = bodyClassBeforeTest;
  for (const child of Array.from(document.body.childNodes)) if (!bodyChildrenBeforeTest.includes(child)) child.parentNode?.removeChild(child);
  if (window.location.href !== urlBeforeTest) (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(urlBeforeTest);
  if (window.matchMedia !== matchMediaBeforeTest) window.matchMedia = matchMediaBeforeTest;
  const leaked = (Object.keys(nativeTimers) as (keyof typeof nativeTimers)[]).filter((k) => globalThis[k] !== nativeTimers[k]);
  for (const k of leaked) (globalThis as Record<string, unknown>)[k] = nativeTimers[k];
  if (leaked.length > 0) throw new Error(`This test left ${leaked.join(", ")} replaced. Restore the real ${leaked.length > 1 ? "ones" : "one"} in afterEach (or call jest.useRealTimers()) so later test files get working timers.`);
});

// MEDIA-POLISH-01: the kit Player now draws on Home's media pages in tests (the watch page, the docked mini bar). Media Chrome's
// custom elements build CSS happy-dom cannot parse, so the run swaps them for the kit's own stub, as the kit's test run does
// (@maipai/ui tests/mediaChromeStub.tsx). Media Chrome's drawing is checked in a real browser.
const { mediaChromeStub } = await import("@maipai/ui/tests/mediaChromeStub");
mock.module("media-chrome/react", () => mediaChromeStub);
