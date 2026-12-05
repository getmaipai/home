import { expect, test } from "bun:test";
import { composerHostFor, makingNoticeFor, mediaDemoOf, type ComposerModesResponse } from "@/shell/composer/composerModes";

test("media demos are opt-in and require a dev hub", () => {
  expect(mediaDemoOf("", true)).toBeNull();
  expect(mediaDemoOf("?demo=confirm", false)).toBeNull();
  expect(mediaDemoOf("?demo=edit-result", false)).toBeNull();
  expect(mediaDemoOf("?demo=confirm", true)).toBe("confirm");
  expect(mediaDemoOf("?demo=edit-result", true)).toBe("edit-result");
  expect(mediaDemoOf("?demo=other", true)).toBeNull();
});

test("video confirm demo clears only video readiness notice in dev", () => {
  const paused = (kind: "picture" | "video") => `${kind} paused`;
  expect(makingNoticeFor("video", "", true, paused)).toBe("video paused");
  expect(makingNoticeFor("video", "?demo=confirm", false, paused)).toBe("video paused");
  expect(makingNoticeFor("video", "?demo=edit-result", true, paused)).toBe("video paused");
  expect(makingNoticeFor("picture", "?demo=confirm", true, paused)).toBe("picture paused");
  expect(makingNoticeFor("video", "?demo=confirm", true, paused)).toBeUndefined();
});

const response: ComposerModesResponse = {
  band: "adult",
  modes: [{
    id: "picture", label: "Picture", icon: "image", route: "/apps/image/create", engine: "image", placeholder: "Describe it", references: [{ id: "reference", label: "Image reference", kind: "picture", max: 3 }],
    chips: [{ id: "shape", label: "Shape", group: "Shape", icon: "crop", iconOnly: true, default: "square", options: [{ value: "square", label: "Square", icon: "square" }] }],
    presets: { label: "Presets", chips: [{ id: "template", label: "Templates", default: "", options: [{ value: "cat", label: "Cat", text: "A cat" }] }] },
    tools: [], primary: { label: "Make picture" }, quality: null, availability: "ready", disabledReason: null,
  }, { id: "ask", label: "Ask", icon: "message-circle", route: null, engine: null, placeholder: "Ask anything", references: [], chips: [], presets: null, tools: [], primary: { label: "Send" }, quality: null, availability: null, disabledReason: null }],
};

test("Create host maps chip icons and its template presets into the kit composer", () => {
  const destinations: string[] = [];
  const host = composerHostFor(response, "/apps/image/create", (to) => destinations.push(to));
  expect(host?.modes).toHaveLength(2);
  expect(host?.modes[1]).toBeTruthy();
  expect(host?.modes).toHaveLength(2);
  expect(host?.presets?.chips[0]?.options).toEqual([{ value: "cat", label: "Cat" }]);
  expect(host?.presets?.chips[0]?.options).toEqual([{ value: "cat", label: "Cat" }]);
  host?.presets?.chips[0]?.onValueChange("cat");
  expect(destinations).toEqual(["/apps/image/create?prompt=A+cat"]);
});
