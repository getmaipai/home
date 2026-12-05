import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { InstallDock, buildDock, filmDockItems } from "./InstallDock";
import type { ActivityItemView, HomeJobView, InstallStatusView } from "@/lib/api";

afterEach(cleanup);

const item = (over: Partial<InstallStatusView["items"][number]> = {}) => ({ id: "j1", model: "qwen3-8-27b-huihui-abliterated-iq4-xs", role: "chat", label: "qwen3-8-27b-huihui-abliterated-iq4-xs", state: "running", completedBytes: 972_700_000, totalBytes: 19_443_246_692, reason: null, ...over });
const status = (over: Partial<InstallStatusView> = {}): InstallStatusView => ({
  state: "starter_ready", chatReady: true, complete: false, percent: 5, completedBytes: 972_700_000, totalBytes: 19_443_246_692,
  bytesPerSecond: 44_800_000, etaSeconds: 420, problem: null, items: [item()], ...over,
});
const job: HomeJobView = { id: "stack:j1", kind: "model_download", state: "running", title: "qwen3-8-27b-huihui-abliterated-iq4-xs", actions: ["stop"], progress: { completedBytes: 972_700_000, totalBytes: 19_443_246_692, bytesPerSecond: 44_800_000, items: [{ id: "a.safetensors", label: "a.safetensors", completedBytes: 1, totalBytes: 2, state: "running" }] } };
const show = (admin: boolean, s: InstallStatusView, extra: Partial<Parameters<typeof InstallDock>[0]> = {}) =>
  renderWithQueryClient(<MemoryRouter><InstallDock admin={admin} read={async () => s} readJobs={async () => [job]} {...extra} /></MemoryRouter>);

describe("InstallDock", () => {
  test("says what is installing and why, in plain words, with the percent and time left", async () => {
    const view = show(false, status());
    await view.findByText((text) => text.replace(/\u00a0/g, " ") === "Downloading a chat model (19.4 GB)");
    expect(view.container.textContent).not.toContain("qwen3-8-27b-huihui-abliterated-iq4-xs");
    view.getByText("5%");
    view.getByText("about 7 min left · 44.8 MB/s");
  });

  // K4-2a: the install card is the kit StatusCard, so the download shows its own tabular byte counter.
  test("the install card is the kit status card with a bytes line", async () => {
    const view = show(false, status());
    const card = await view.findByTestId("install-dock-card");
    const section = card.querySelector("[data-status-kind=progress]");
    expect(section).not.toBeNull();
    const bytes = card.querySelector("[data-slot=status-card-bytes]");
    expect(bytes?.textContent?.replace(/\u00a0/g, " ")).toBe("972.7 MB of 19.4 GB");
  });

  test("is centred in the content area by its own structure: fixed, full-width flex row, justify-center, max 28rem", async () => {
    const view = show(true, status());
    const dock = await view.findByTestId("install-dock");
    expect(dock.className).toContain("fixed");
    expect(dock.className).toContain("justify-center");
    expect(dock.className).toContain("bottom-0");
    expect(dock.className).toContain("safe-area-inset-bottom");
    expect(view.getByTestId("install-dock-card").className).toMatch(/max-w-md/);
    expect(view.getByTestId("install-dock-card").className).toContain("w-full");
  });

  test("centres on the chat column when the page has one, else on the content beside the rail", async () => {
    const workspace = document.createElement("main");
    workspace.setAttribute("data-slot", "rail-workspace");
    workspace.getBoundingClientRect = () => ({ left: 64, right: 1000, top: 0, bottom: 0, width: 936, height: 0, x: 64, y: 0, toJSON() {} });
    document.body.append(workspace);
    const chat = document.createElement("div");
    chat.setAttribute("data-slot", "chat-pane");
    chat.getBoundingClientRect = () => ({ left: 345, right: 1000, top: 0, bottom: 0, width: 655, height: 0, x: 345, y: 0, toJSON() {} });
    document.body.append(chat);
    Object.defineProperty(document.documentElement, "clientWidth", { value: 1100, configurable: true });
    try {
      const view = show(false, status());
      const dock = await view.findByTestId("install-dock");
      await waitFor(() => expect(dock.style.left).toBe("345px"));
      expect(dock.style.right).toBe("100px");
      chat.remove();
      await waitFor(() => expect(dock.style.left).toBe("64px"));
      Object.defineProperty(document.documentElement, "clientWidth", { value: 390, configurable: true });
      await waitFor(() => expect(dock.style.left).toBe("0px"));
      expect(dock.style.right).toBe("0px");
    } finally { workspace.remove(); chat.remove(); }
  });

  test("an admin opens it like an accordion; a non-admin gets no control", async () => {
    const admin = show(true, status());
    const toggle = await admin.findByRole("button", { name: "Show details" });
    fireEvent.click(toggle);
    await admin.findByRole("button", { name: "Hide details" });
    const details = await admin.findByTestId("install-dock-details");
    expect(details.textContent).toContain("Downloading a chat model");
    expect(details.textContent).toContain("A model for chat on this computer");
    expect(admin.getByRole("button", { name: /cancel/i })).toBeTruthy();
    cleanup();
    const plain = show(false, status());
    await plain.findByTestId("install-dock");
    expect(plain.queryByRole("button", { name: "Show details" })).toBeNull();
    expect(plain.container.querySelector("[aria-expanded]")).toBeNull();
    expect(plain.queryByTestId("install-dock-details")).toBeNull();
  });

  test("several installs show the first with +N more and one weighted percent", () => {
    const model = buildDock(status({ items: [item({ id: "a", completedBytes: 0, totalBytes: 1_000_000_000 }), item({ id: "b", model: "flux2-klein", role: "image", completedBytes: 500_000_000, totalBytes: 1_000_000_000, state: "queued" }), item({ id: "c", model: "ddgs", completedBytes: 500_000_000, totalBytes: 1_000_000_000, state: "queued" })] }));
    expect(model.active).toHaveLength(3);
    expect(model.percent).toBe(33);
    expect(model.primary?.key).toBe("a");
  });

  test("shows +2 more beside the primary install", async () => {
    const many = status({ items: [item({ id: "a" }), item({ id: "b", model: "flux2-klein", state: "queued", completedBytes: 0 }), item({ id: "c", model: "ddgs", state: "queued", completedBytes: 0, totalBytes: 10 })] });
    const view = show(false, many);
    await view.findByText(/\+2 more/);
  });

  test("a failure says what did not finish; admins get Try again and a Repairs link, others are told who can fix it", async () => {
    const failedStatus = status({ state: "failed", items: [item({ state: "failed", reason: "The disk is full." })], problem: "A download did not finish." });
    const calls: string[] = [];
    const admin = show(true, failedStatus, { retry: async () => { calls.push("retry"); } });
    fireEvent.click(await admin.findByRole("button", { name: "Show details" }));
    fireEvent.click(await admin.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls).toEqual(["retry"]));
    expect(admin.getByRole("link", { name: "Repairs" }).getAttribute("href")).toBe("/repairs");
    cleanup();
    const plain = show(false, failedStatus);
    await plain.findByText("Part of your AI did not finish installing");
    expect(plain.queryByRole("button")).toBeNull();
  });

  test("announces the start once and the finish once, not each percent", async () => {
    let current = status();
    let polls = 0;
    const read = async () => { polls += 1; return current; };
    const view = renderWithQueryClient(<MemoryRouter><InstallDock admin={false} read={read} readJobs={async () => []} /></MemoryRouter>);
    const announcer = view.getByTestId("install-announcer");
    expect(announcer.getAttribute("role")).toBe("status");
    await waitFor(() => expect(announcer.textContent).toContain("has started"));
    expect(view.getByTestId("install-dock").getAttribute("aria-live")).toBeNull();
    expect(polls).toBeGreaterThan(0);
    current = status({ state: "ready", items: [item({ state: "done" })] });
  });

  test("a payload that is not an install status draws nothing and does not crash", async () => {
    const view = renderWithQueryClient(<MemoryRouter><InstallDock admin read={async () => ({}) as InstallStatusView} readJobs={async () => ({}) as unknown as HomeJobView[]} /></MemoryRouter>);
    await new Promise((r) => setTimeout(r, 20));
    expect(view.queryByTestId("install-dock")).toBeNull();
  });

  test("renders nothing visible when nothing is installing", async () => {
    const view = show(true, status({ state: "ready", items: [item({ state: "done" })] }));
    await new Promise((r) => setTimeout(r, 20));
    expect(view.queryByTestId("install-dock")).toBeNull();
  });
});

describe("InstallDock making jobs", () => {
  const making: HomeJobView = { id: "v1", kind: "video", state: "running", title: "A dog on a beach", progress: { percent: 40 } };
  test("a running sound effect says sound, a song says song", () => {
    expect(buildDock(null, [{ id: "song:a", kind: "song", state: "running", title: "Rain", progress: { percent: 10 }, provenance: { sound: true } }]).primary?.label).toBe("Making a sound");
    expect(buildDock(null, [{ id: "song:b", kind: "song", state: "running", title: "Tune", progress: { percent: 10 } }]).primary?.label).toBe("Making a song");
  });
  test("a running video shows with its percent when nothing is installing, and links to its app", () => {
    const model = buildDock(null, [making]);
    expect(model.primary?.label).toBe("Making a video");
    expect(model.percent).toBe(40);
    expect(model.primary?.href).toBe("/apps/video");
  });
  test("a running film is one dock row from the Activity list, with its percent and link; a waiting or finished film is not a making row (VF-FILMDOCK-01)", () => {
    const film = (state: ActivityItemView["state"], id = "film:f1"): ActivityItemView => ({ id, source: "job", state, title: "Crossing", line: "Step 3 of 6", percent: 50, typicalMinutes: null, href: "/apps/video/film-maker", at: "2026-11-20T10:00:00.000Z" });
    const rows = filmDockItems([film("making"), film("attention", "film:f2"), film("done", "film:f3"), { ...film("making", "video:v1") }]);
    expect(rows.map((row) => row.key)).toEqual(["make:film:f1"]);
    const model = buildDock(null, [], rows);
    expect(model.primary).toMatchObject({ label: "Making a film", percent: 50, href: "/apps/video/film-maker" });
    expect(buildDock(null, [making], rows).active).toHaveLength(2);
  });
  test("another person's job row and a finished job are not shown", () => {
    expect(buildDock(null, [{ id: "x", kind: "video", forPersonName: "Nova" }, { ...making, state: "done" }]).primary).toBeNull();
  });
  test("a non-admin sees the strip for their own make", async () => {
    const view = renderWithQueryClient(<MemoryRouter><InstallDock admin={false} read={async () => status({ state: "none", items: [] })} readJobs={async () => [making]} /></MemoryRouter>);
    await view.findByText("Making a video");
    view.getByText("40%");
  });
});

describe("InstallDock finish wording and stacking", () => {
  test("finishedLine names what was made and falls back to the install sentence", async () => {
    const { finishedLine } = await import("./InstallDock");
    expect(finishedLine("a picture")).toBe("Your picture is ready.");
    expect(finishedLine("a video")).toBe("Your video is ready.");
    expect(finishedLine("a song")).toBe("Your song is ready.");
    expect(finishedLine(null)).toBe("The install finished.");
  });

  test("announces a finished video by name", async () => {
    let rows: HomeJobView[] = [{ id: "v1", kind: "video", state: "running", title: "x", progress: { percent: 40 } }];
    const view = renderWithQueryClient(<MemoryRouter><InstallDock admin={false} read={async () => status({ state: "none", items: [] })} readJobs={async () => rows} /></MemoryRouter>);
    await view.findByText("Making a video");
    rows = [];
    await waitFor(() => expect(view.getByTestId("install-announcer").textContent).toBe("Your video is ready."), { timeout: 8000 });
  }, 12000);

  test("stacks above the mini player when it is taller than the phone bar", async () => {
    const nav = document.createElement("div");
    nav.setAttribute("data-slot", "phone-nav");
    const mini = document.createElement("div");
    mini.setAttribute("data-slot", "global-mini-player");
    for (const [node, top] of [[nav, window.innerHeight - 49], [mini, window.innerHeight - 120]] as const) {
      Object.defineProperty(node, "offsetParent", { value: document.body, configurable: true });
      node.getBoundingClientRect = () => ({ left: 0, right: 0, top, bottom: 0, width: 0, height: 0, x: 0, y: top, toJSON() {} });
      document.body.append(node);
    }
    try {
      const view = show(true, status());
      const dock = await view.findByTestId("install-dock");
      await waitFor(() => expect(dock.style.bottom).toBe("120px"));
    } finally { nav.remove(); mini.remove(); }
  });
});

// ACTIVITY-PAGE-01 (PRO-LOOK-01 section 23): a making card links to Activity, and a job that ends while the person is here becomes its DONE or
// COULD NOT FINISH card for a short time, with Open (or Try again) and Activity.
describe("InstallDock making jobs end", () => {
  const running: HomeJobView = { id: "video:v1", kind: "video", state: "running", title: "A dog on a beach", progress: { percent: 40 } };
  const entry = (over: Partial<ActivityItemView>): ActivityItemView => ({ id: "video:v1", source: "video", state: "done", title: "A dog on a beach", line: null, percent: null, typicalMinutes: null, href: "/apps/video/create", at: new Date().toISOString(), ...over });
  const mount = (rows: () => HomeJobView[], activity: () => ActivityItemView[]) => renderWithQueryClient(
    <MemoryRouter><InstallDock admin={false} read={async () => status({ state: "none", items: [] })} readJobs={async () => rows()} readActivity={async () => ({ items: activity(), seenAt: null, dot: "none" })} /></MemoryRouter>,
  );

  test("the live making card links to the Activity page", async () => {
    const view = mount(() => [running], () => []);
    const link = await view.findByTestId("install-dock-activity");
    expect(link.getAttribute("href")).toBe("/activity");
  });

  test("STATUS-CARD-ONE-01: a make in progress is the one status card with its preview, percent, Open and Stop", async () => {
    const stop = mock(async () => ({}));
    const view = renderWithQueryClient(
      <MemoryRouter><InstallDock admin={false} stop={stop} read={async () => status({ state: "none", items: [] })} readJobs={async () => [{ ...running, actions: ["stop"] }]} readActivity={async () => ({ items: [entry({ state: "making", percent: 40, line: "Making your video.", thumbnailUrl: "/api/videos/jobs/v1/preview?v=1" })], seenAt: null, dot: "none" })} /></MemoryRouter>,
    );
    const card = await view.findByTestId("install-dock-card");
    await waitFor(() => expect(card.querySelector("[data-status-kind=progress]")).toBeTruthy());
    expect(card.textContent).toContain("Making now");
    expect(card.textContent).toContain("A dog on a beach");
    expect(card.textContent).toContain("40%");
    expect(card.querySelector("[data-slot=status-card-preview]")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledWith("video:v1");
  });

  test("a job that finishes while the person is here shows its DONE card with Open and Activity, and nothing before it started", async () => {
    let rows: HomeJobView[] = [running];
    let items: ActivityItemView[] = [entry({ state: "done" })];
    const view = mount(() => rows, () => items);
    await view.findByText("Making a video");
    expect(view.queryByTestId("install-dock-ended")).toBeNull();
    rows = [];
    await view.queryClient.invalidateQueries();
    const card = await view.findByTestId("install-dock-ended", {}, { timeout: 4000 });
    expect(card.textContent).toContain("Done");
    expect(card.textContent).toContain("A dog on a beach");
    expect(card.querySelector("[data-status-kind=done]")).toBeTruthy();
    expect(view.getByRole("button", { name: "Open" })).toBeTruthy();
    expect(view.getByRole("button", { name: "Activity" })).toBeTruthy();
    items = [];
  });

  test("a job that fails shows COULD NOT FINISH with the next step and Try again", async () => {
    let rows: HomeJobView[] = [running];
    const view = mount(() => rows, () => [entry({ state: "failed", line: "I couldn't make that video. Try again, or ask for something simpler." })]);
    await view.findByText("Making a video");
    rows = [];
    await view.queryClient.invalidateQueries();
    const card = await view.findByTestId("install-dock-ended", {}, { timeout: 4000 });
    expect(card.querySelector("[data-status-kind=problem]")).toBeTruthy();
    expect(card.textContent).toContain("Could not finish");
    expect(card.textContent).toContain("Try again, or ask for something simpler.");
    expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  test("an old finished job from before this page opened shows no card", async () => {
    const view = mount(() => [], () => [entry({ state: "done" })]);
    await waitFor(() => expect(view.container.querySelector("[data-testid=install-dock-announcer], [data-testid=install-announcer]")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(view.queryByTestId("install-dock-ended")).toBeNull();
  });
});
