"use client";

import { i18n } from "@lingui/core";
// SHELL-02 slice 6: the composer's "+" menu (Add: photos and files, a
// phone's camera; behind the unwired-controls flag: Create image, Web
// search, and Apps - see that flag's own comment below) and the
// context that carries a chosen app into the next send. Composed only
// from shipped pieces: `ComposerPrimitive` (real
// assistant-ui runtime primitives), `elements/composer.tsx`'s
// `ComposerMenu`/`ComposerMenuItem`/`ComposerAttachButton` (the same
// presentational primitives `ComposerThinkingControl` in
// ChatPage.tsx already composes, same `DismissableLayer` dismiss
// pattern - a design-resolver ruling, 2026-09-22, docs/dev.md, after
// Popover was found to fight `ComposerMenu`'s own positioning), and the
// kit's `IconTile`/`getIcon` (the same icon source
// `apps/library/appPresentation.ts`'s `kindStyle()` already established for a package's
// kind - manifests carry no icon field of their own).
//
// This is the composer's ONE "+" control (`ComposerAddAttachmentOverride`,
// commons ui-v0.5.34): the shipped bare `ComposerAddAttachment` button
// would otherwise render right beside it, a second "+" doing something
// different - see commons commit d438eac.
import { createContext, useContext, useState, type ComponentProps, type ComponentType } from "react";
import { DismissableLayer } from "radix-ui/internal";
import { ComposerPrimitive, useAuiEvent } from "@assistant-ui/react";
import { notify } from "@/lib/notify";
import { useComposerAddAttachment } from "@assistant-ui/core/react";
import { useQuery } from "@tanstack/react-query";
import { ComposerAttachButton, ComposerMenu, ComposerMenuItem, ComposerMenuLabel } from "@maipai/ui/src/elements/composer";
import { useBreakpoint } from "@maipai/ui/src/hooks/useBreakpoint";
import { IconTile } from "@maipai/ui/src/primitives/IconTile";
import { getIcon } from "@maipai/ui/src/icons";
import { useChatFileDrop } from "@/apps/chat/composerFileDrop";
import { kindStyle } from "@/apps/library/appPresentation";
import { AdminContext } from "@/apps/chat/chatThreadContexts";
import { readyRole } from "@/apps/chat/engineRoles";
import { setSkillPick } from "@/apps/chat/skillPick";
import { useUsableSkills } from "@/apps/chat/useUsableSkills";
import { api, type EnginesOverview, type InstalledPackage } from "@/lib/api";

// Owner ruling relayed by the coordinator, 2026-09-22: don't ship a
// control with nothing real behind it. Web search as an explicit tool
// and app-scoping's actual effect on the turn both need turn-request
// fields `routes/turn.ts` doesn't carry yet (U2's own scope, the old
// turn path is frozen - see docs/BACKLOG.md's U2 rows); Create image
// has no generation tool, route, or wire field at all, not just an
// unready role. Apps joined this list live, 2026-09-22 (Jesse): every
// installed package listed here (taller than the screen) with no real
// effect from picking one, the same underlying gap as Web search's -
// gating the group itself is the honest fix, not just the effect. All
// four render and are unit-tested with the flag forced on
// (`__setUnwiredControlsForTests`, below) - never in a real
// household's default view until their own wire lands.
let unwiredControlsEnabled = false;

export function unwiredControlsAreEnabled(): boolean {
  return unwiredControlsEnabled;
}

/** A code review (SHELL-02 slice 6) caught this: with no code path
 * anywhere setting the flag true, "unit-tested... with the flag
 * forced on" had nothing in the tree to prove it. The same
 * `__resetXForTests`-shaped test-only setter `llmSupervisor.ts`/
 * `documentExtraction.ts` already use. */
export function __setUnwiredControlsForTests(enabled: boolean): void {
  unwiredControlsEnabled = enabled;
}

/** Lifted the same way `ThinkingModeContext`/`BareModeContext` are
 * (ChatPage.tsx): `useChatRuntimeHook`'s adapter deps read this via
 * a ref, single-shot, the same `consumeSupersedes()` shape - chosen
 * once, ridden on the next send, then cleared, never a mode that
 * outlives the turn it was picked for. */
export const PackageScopeContext = createContext<{ scope: InstalledPackage | null; setScope: (pkg: InstalledPackage | null) => void }>({
  scope: null,
  setScope: () => {},
});

const CameraIcon = getIcon("camera");
const FileTextIcon = getIcon("file-text");
const MusicIcon = getIcon("music");
const SearchIcon = getIcon("search");
const SparklesIcon = getIcon("sparkles");

// Live finding 2026-09-22 (Jesse): the previous, stacked name/description
// layout ran oversized and still truncated ("Add photos and files" over
// "Images, text, and Markdown f..." in a wide-padded row) - `w-72`
// (composer.tsx's own ComposerMenu width) has no room for two full-width
// lines per item at readable size. `elements/composer.tsx`'s own
// ComposerCommandItem is the shipped one-line form (name, then a short
// grey description sharing the SAME row) - used as shipped here instead
// of inventing a second stacked layout.
function ComposerAddMenuItem({ icon, name, description, className, ...props }: { icon: ComponentType<{ className?: string }>; name: string; description: string } & Omit<ComponentProps<typeof ComposerMenuItem>, "children">) {
  const Icon = icon;
  // ChatGPT-style row (Jesse, 2026-10-17): icon and one short label, no
  // description line (it was truncated). The explanation rides on the native
  // `title` tooltip, which the Element passes through.
  return (
    <ComposerMenuItem title={description} {...props} className={className}>
      <Icon className="text-foreground/35 size-4 shrink-0" />
      <span className="font-medium whitespace-nowrap">{name}</span>
    </ComposerMenuItem>
  );
}

function GroupLabel({ children }: { children: string }) {
  return <div className="text-foreground/40 px-2.5 pt-2 pb-1 text-base font-medium uppercase tracking-wide first:pt-1">{children}</div>;
}

/** Add photos and files: the shipped `ComposerPrimitive.AddAttachment`
 * (opens the native file picker, accepts whatever the runtime's
 * attachments adapter declares - images, text/Markdown and PDF/office
 * `useChatRuntime`'s own `CompositeAttachmentAdapter`), styled as a
 * menu row via `asChild` instead of its own bare button. */
function AddPhotosAndFilesItem({ onSelect, photos, reason }: { onSelect: () => void; photos: boolean; reason: string }) {
  return (
    <>
    <ComposerPrimitive.AddAttachment asChild>
      {photos
        ? <ComposerAddMenuItem icon={FileTextIcon} name="Add photos and files" description={i18n._({ id: "Images, text, PDF, Office", message: "Images, text, PDF, Office" })} onClick={onSelect} />
        : <ComposerAddMenuItem icon={FileTextIcon} name="Add files" description={reason} onClick={onSelect} />}
    </ComposerPrimitive.AddAttachment>
    {/* Pictures are off on purpose (profile setting or no vision model): the
        picker then omits images, so say why in one plain line, not silently. */}
    {!photos && <ComposerMenuLabel>{reason}</ComposerMenuLabel>}
    </>
  );
}

/** MUSIC-REMIX-01 R2b: whether this person may attach a song to change (adults until the teen and child lane lands, song-remix 3.4). Off by default so a menu outside the chat page never offers a control it cannot honour. */
export const AudioUploadsContext = createContext<boolean>(false);

function AddAudioItem({ onSelect }: { onSelect: () => void }) {
  const { addAttachment, disabled } = useComposerAddAttachment();
  const allowed = useContext(AudioUploadsContext);
  if (!allowed) return null;
  return <ComposerAddMenuItem icon={MusicIcon} name="Add a song or audio file" description={i18n._({ id: "MP3, M4A, WAV, AAC, OGG or FLAC", message: "MP3, M4A, WAV, AAC, OGG or FLAC" })} disabled={disabled} onClick={() => {
    const input = document.createElement("input"); input.type = "file"; input.accept = "audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,audio/aac,audio/ogg,audio/flac,.mp3,.m4a,.wav,.aac,.ogg,.flac"; input.hidden = true;
    input.onchange = () => { const file = input.files?.[0]; input.remove(); if (file) void addAttachment(file); };
    document.body.appendChild(input); input.click(); onSelect();
  }} />;
}

/** UPLOAD-IMG-02: whether this person may send pictures - ChatPage's
 * own `photoUploadsEnabled`, the same value its image attachment adapter is
 * built from (chat.photo_uploads; a child stays off until a parent turns it
 * on). Passed down as-is, never recomputed here. Off by default so a menu
 * outside the chat page never offers a photo control it cannot honour. */
export type PhotoUploadsState = { settingAllowed: boolean; modelCanReadPictures: boolean };
export const PhotoUploadsContext = createContext<PhotoUploadsState>({ settingAllowed: false, modelCanReadPictures: false });

/** UPLOAD-IMG-02: the plain line for a refused file. assistant-ui reports a
 * refused add as an event, never a tile, so without this a fifth picture,
 * a 12 MB one or a child's pasted photo would silently do nothing. The
 * adapter's own messages are already plain (CHAT_IMAGE_REFUSAL and the
 * photo-uploads line); the runtime's own "not accepted" text is not. */
export function attachmentAddErrorMessage(error: { reason: string; message: string; contentType?: string; code?: string }, photosAllowed: boolean, modelCanReadPictures = true): string {
  if (error.code === "ai_installing" || error.message.includes("still downloading")) return "The AI is still installing. Photos will work when the install finishes.";
  if (error.reason === "not-accepted") {
    if (!photosAllowed && error.contentType?.toLowerCase().startsWith("image/")) return "That one isn't available here. Try something else.";
    if (!modelCanReadPictures && error.contentType?.toLowerCase().startsWith("image/")) return "Pictures need a ready vision model.";
    return "That kind of file can't be added here.";
  }
  return error.message || "That file could not be added.";
}

/** Shows the plain line for a refused file, once, as a toast. */
function useAttachmentAddErrorToast(photosAllowed: boolean, modelCanReadPictures: boolean): void {
  useAuiEvent("composer.attachmentAddError", (error) => {
    notify.problem(attachmentAddErrorMessage(error, photosAllowed, modelCanReadPictures), { id: "composer-attachment-add-error" });
  });
}

/** Take a photo: no shipped Element or primitive exposes the file
 * input's native `capture` attribute (`ComposerPrimitive.AddAttachment`
 * builds its own hidden input with no way to set it - checked against
 * the primitive's own source, `@assistant-ui/react`'s
 * `ComposerAddAttachment.js`). Composed instead from the same public
 * `useComposerAddAttachment()` hook that primitive itself calls
 * internally, adding only the native HTML attribute - no new visual
 * component, the menu row is the same shipped `ComposerMenuItem`.
 * Phone-only (`capture` has no meaning on a desktop file dialog): CSS
 * hides it above the phone breakpoint, the same `sm:hidden` convention
 * already used for touch-only controls elsewhere in the shell. */
function TakeAPhotoItem({ onSelect }: { onSelect: () => void }) {
  const { addAttachment, disabled } = useComposerAddAttachment();
  const openCamera = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.capture = "environment";
    input.hidden = true;
    const cleanup = () => {
      if (document.body.contains(input)) document.body.removeChild(input);
    };
    input.onchange = async () => {
      const file = input.files?.[0];
      cleanup();
      if (file) await addAttachment(file);
    };
    // A code review caught this: the input's own `cancel` event has
    // patchy cross-browser support (Safari only gained it in 16.4) -
    // the window regaining focus is the reliable cross-browser signal
    // that the native camera sheet closed, picked or not. `cleanup()`
    // already ran for a real pick (`onchange`, above); this is only
    // the fallback for "closed with nothing chosen", and a no-op by
    // then either way (`contains` guards it).
    window.addEventListener("focus", cleanup, { once: true });
    document.body.appendChild(input);
    input.click();
  };
  return (
    <ComposerAddMenuItem
      icon={CameraIcon}
      name="Take a photo"
      description={i18n._({ id: "This device's camera", message: "This device's camera" })}
      className="sm:hidden"
      disabled={disabled}
      onClick={() => {
        openCamera();
        onSelect();
      }}
    />
  );
}

function CreateImageItem({ overview, onSelect }: { overview: EnginesOverview | undefined; onSelect: () => void }) {
  if (!unwiredControlsAreEnabled()) return null;
  if (!readyRole(overview, "image")) return null;
  return <ComposerAddMenuItem icon={SparklesIcon} name="Create image" description={i18n._({ id: "Generate a picture", message: "Generate a picture" })} onClick={onSelect} />;
}

function WebSearchItem({ onSelect }: { onSelect: () => void }) {
  if (!unwiredControlsAreEnabled()) return null;
  return <ComposerAddMenuItem icon={SearchIcon} name="Web search" description={i18n._({ id: "Search the web", message: "Search the web" })} onClick={onSelect} />;
}

function AppsGroup({ onSelect }: { onSelect: (pkg: InstalledPackage) => void }) {
  // Found live, 2026-09-22 (Jesse): every installed package (timer,
  // trivia, math, lock the door, lights off, convert, write a
  // document, and on) listed here, taller than the screen - and
  // choosing one does nothing today, since app-scoping's actual
  // effect on the turn sits behind the same unwired-controls flag as
  // Create image/Web search (consumePackageScope's own comment,
  // chatModelAdapter.ts). Gated the same way: the group itself, not
  // just its effect, until U2 makes scoping real.
  // A code review caught this: fetching the plugins list unconditionally
  // meant every household's default menu open (the flag off) still hit
  // /api/plugins for a group it was about to render as null - `enabled`
  // is the query's own way to not run at all, not just discard the result.
  const query = useQuery<InstalledPackage[]>({ queryKey: ["plugins"], queryFn: () => api.plugins(), enabled: unwiredControlsAreEnabled() });
  if (!unwiredControlsAreEnabled()) return null;
  // Every other ChatPage test's own fetch stub answers an endpoint
  // it doesn't know about with a bare `{}` (its own established
  // convention, e.g. `stubFetch()` above) - this menu now mounts on
  // every one of those renders, so a non-array response here is a real
  // case this component meets constantly, not a hypothetical.
  const apps = (Array.isArray(query.data) ? query.data : []).filter((pkg) => pkg.status === "enabled");
  if (apps.length === 0) return null;
  return (
    <>
      <GroupLabel>{i18n._({ id: "Apps", message: "Apps" })}</GroupLabel>
      {apps.map((pkg) => {
        const style = kindStyle(pkg.kind);
        // Deliberate type-floor exception: same compact-row shape as
        // ComposerAddMenuItem above, `text-xs` on the description only.
        return (
          <ComposerMenuItem key={pkg.id} title={pkg.description} onClick={() => onSelect(pkg)}>
            <IconTile icon={style.icon} hue={style.hue} size="sm" glow={false} />
            <span className="font-medium whitespace-nowrap">{pkg.display}</span>
          </ComposerMenuItem>
        );
      })}
    </>
  );
}

/** The other ways to start a message (Picture, Video, Song...), carried from the chat thread so the "+" menu can offer them as an override.
 * Plain Ask is the default and never drawn as a pill beside the box. */
export interface ComposerModeOverrides { modes: ReadonlyArray<{ id: string; label: string; icon: string }>; mode: string; setMode: (id: string) => void; askId: string }
export const ComposerModeOverrideContext = createContext<ComposerModeOverrides | null>(null);

function ModeOverrideGroup({ onSelect }: { onSelect: () => void }) {
  const overrides = useContext(ComposerModeOverrideContext);
  const others = overrides?.modes.filter((m) => m.id !== overrides.askId) ?? [];
  if (!overrides || others.length === 0) return null;
  return (
    <>
      <GroupLabel>{i18n._({ id: "Make something", message: "Make something" })}</GroupLabel>
      {others.map((m) => <ComposerAddMenuItem key={m.id} icon={getIcon(m.icon)} name={m.label} description={m.label} onClick={() => { overrides.setMode(m.id); onSelect(); }} />)}
    </>
  );
}

/** The person's saved skills: picking one makes the next message follow it. */
function SkillsGroup({ onSelect }: { onSelect: () => void }) {
  const skills = useUsableSkills();
  if (skills.length === 0) return null;
  return (
    <>
      <GroupLabel>{i18n._({ id: "Skills", message: "Skills" })}</GroupLabel>
      {skills.map((skill) => <ComposerAddMenuItem key={skill.id} icon={SparklesIcon} name={skill.name} description={skill.when_to_use} onClick={() => { setSkillPick({ id: skill.id, name: skill.name }); onSelect(); }} />)}
    </>
  );
}

export function ComposerAddMenu() {
  const [open, setOpen] = useState(false);
  const { setScope } = useContext(PackageScopeContext);
  const photoAccess = useContext(PhotoUploadsContext);
  const photosAllowed = photoAccess.settingAllowed && photoAccess.modelCanReadPictures;
  const photoDisabledReason = !photoAccess.settingAllowed
    ? "That one isn't available here. Try something else."
    : "Pictures need a ready vision model.";
  useAttachmentAddErrorToast(photoAccess.settingAllowed, photoAccess.modelCanReadPictures);
  useChatFileDrop();
  const breakpoint = useBreakpoint();
  const hasModeOverrides = (useContext(ComposerModeOverrideContext)?.modes.length ?? 0) > 1;
  const directAttachment = breakpoint.atLeast(640) && photosAllowed && !hasModeOverrides;
  // GET /api/engines is owner/admin only (a 403 console error for anyone else).
  const isAdmin = useContext(AdminContext);
  const enginesQuery = useQuery<EnginesOverview>({ queryKey: ["engines"], queryFn: () => api.engines(), enabled: !directAttachment && isAdmin });
  const close = () => setOpen(false);
  if (directAttachment) {
    return (
      <ComposerPrimitive.AddAttachment asChild>
        <ComposerAttachButton aria-label={i18n._({ id: "Add", message: "Add" })} />
      </ComposerPrimitive.AddAttachment>
    );
  }
  return (
    // UPLOAD-IMG-02: not `relative` - the menu anchors on the kit's own
    // `relative` action wrapper at the composer's right edge, so "end" below
    // keeps the whole menu on a phone screen (anchored to this small wrapper
    // it ran off one edge or the other).
    <DismissableLayer.Root onDismiss={open ? close : undefined}>
      <ComposerAttachButton
        aria-label={i18n._({ id: "Add", message: "Add" })}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      />
      {/* Opens directly above the "+": it sits at the composer's start edge
          (the compact grid's lead cell), and the menu anchors to the
          composer root, so "start" lines the two up. "end" put it over
          the right corner (Jesse, live, 2026-10-17). */}
      <ComposerMenu open={open} inert={!open} align="start">
        <GroupLabel>{i18n._({ id: "Add", message: "Add" })}</GroupLabel>
        <AddPhotosAndFilesItem onSelect={close} photos={photosAllowed} reason={photoDisabledReason} />
        <AddAudioItem onSelect={close} />
        {photosAllowed && <TakeAPhotoItem onSelect={close} />}
        <CreateImageItem overview={enginesQuery.data} onSelect={close} />
        <WebSearchItem onSelect={close} />
        <ModeOverrideGroup onSelect={close} />
        <SkillsGroup onSelect={close} />
        <AppsGroup
          onSelect={(pkg) => {
            setScope(pkg);
            close();
          }}
        />
      </ComposerMenu>
    </DismissableLayer.Root>
  );
}
