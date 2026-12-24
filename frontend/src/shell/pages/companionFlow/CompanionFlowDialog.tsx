import { i18n } from "@lingui/core";
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { useNavigate } from "react-router-dom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Progress } from "@maipai/ui/src/primitives/Progress";
import { DestructiveConfirm } from "@maipai/ui/src/primitives/DestructiveConfirm";
import { api } from "@/lib/api";
import { AnimateStep } from "@/shell/pages/companionFlow/AnimateStep";
import { CustomizeStep } from "@/shell/pages/companionFlow/CustomizeStep";
import { CreateCharacterStep } from "@/shell/pages/companionFlow/CreateCharacterStep";
import { flowErrorText, synthOwnedLine } from "@/shell/pages/companionFlow/errors";
import { EditChoice, type EditChoiceTarget } from "@/shell/pages/companionFlow/EditChoice";
import { StatusCard } from "@maipai/ui/src/elements/status-card";

const STEPS = () => ([
  { title: i18n._({ id: "Create Character", message: "Create Character" }), line: i18n._({ id: "Design your synth's appearance", message: "Design your synth's appearance" }) },
  { title: i18n._({ id: "Animate Character", message: "Animate Character" }), line: i18n._({ id: "Generate and review your animations", message: "Generate and review your animations" }) },
  { title: i18n._({ id: "Customize Synth", message: "Customize Synth" }), line: i18n._({ id: "Give your synth a voice, personality, and history", message: "Give your synth a voice, personality, and history" }) },
] as const);

/** The three-screen companion dialog. Screen 3 saves and publishes. `initialStep` (editing only) opens on a later screen. */
export function CompanionFlowDialog({ companionId, initialName, initialStep = 0, choose = false, link = null }: { companionId: string | null; initialName: string; initialStep?: number; choose?: boolean; link?: { synth_id: string; can_edit_synth: boolean } | null }) {
  const navigate = useNavigate();
  const [step, setStep] = useState(companionId ? initialStep : 0);
  // Editing a synth that exists opens on a short choice (change look, animate, personality); a new synth starts on step 1.
  const [choosing, setChoosing] = useState(Boolean(companionId) && choose);
  const pick = (target: EditChoiceTarget) => { setStep(target === "look" ? 0 : target === "animate" ? 1 : 2); setChoosing(false); };
  const [draft, setDraft] = useState<{ id: string | null; pictures: number; name: string }>({ id: companionId, pictures: 1, name: initialName });
  const [sheetJob, setSheetJob] = useState<string | null>(null);
  const [justApproved, setJustApproved] = useState(false);
  const [asking, setAsking] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState("");
  // LINK-01: the look and animations of a link belong to its synth. Someone who may edit the synth works on the synth's id; the link id stays the draft (Customize saves to it).
  const synthId = link?.can_edit_synth ? link.synth_id : null;
  const synthLocked = Boolean(link) && !link!.can_edit_synth;
  // Shown in place of the look and animation screens; a plain card (no wrapper around the kit element).
  const ownedCard = (onContinue: () => void, onBack?: () => void) => <StatusCard kind="info" title={i18n._({ id: "Animation belongs to the synth", message: "Animation belongs to the synth" })} line={synthOwnedLine()} action={{ label: i18n._({ id: "Continue", message: "Continue" }), onSelect: onContinue }} {...(onBack ? { secondary: { label: i18n._({ id: "Back", message: "Back" }), onSelect: onBack } } : {})} />;
  const onDraft = useCallback((state: { id: string | null; pictures: number; name: string }) => setDraft(link ? { ...state, id: companionId } : state), [link, companionId]);
  // The draft being made right now (the name field was just left); Close waits for it so the keep-or-discard question is never skipped.
  const creating: MutableRefObject<Promise<string> | null> = useRef(null);
  const leave = () => navigate("/companions");
  async function close() {
    const pending = creating.current;
    if (pending) {
      const id = await pending.catch(() => null);
      if (id) { setDraft((current) => ({ ...current, id })); setAsking(true); } else leave();
      return;
    }
    // A new draft that holds no picture is clutter; ask once whether to keep it. A synth that already exists (editing) is never put up for discard.
    if (!companionId && draft.id && draft.pictures === 0) setAsking(true); else leave();
  }
  async function discard() {
    setDiscarding(true); setError("");
    try { await api.deleteCompanion(draft.id!); leave(); } catch (e) { setError(flowErrorText(e)); setDiscarding(false); }
  }
  // The address always names the draft and the screen, so a reload, a restored tab or a second tab lands back on this companion instead of an empty first screen.
  // replaceState, not navigate: the router would remount the dialog and drop its state.
  useEffect(() => {
    if (!draft.id || choosing) return;
    const url = `/companions/${encodeURIComponent(draft.id)}/create${step > 0 || companionId ? `?step=${step + 1}` : ""}`;
    if (window.location.pathname + window.location.search !== url) window.history.replaceState(window.history.state, "", url);
  }, [draft.id, step, choosing, companionId]);
  const current = STEPS()[step]!;
  return (
    <>
    <Dialog open onOpenChange={(open) => { if (!open) void close(); }}>
      {/* Opening on a later screen (editing) puts focus on the dialog itself, not on whichever control comes first, so no control shows a stray focus ring. */}
      <DialogContent variant="flow" size={step === 0 && !choosing ? "xl" : "default"} onInteractOutside={(event) => event.preventDefault()} onOpenAutoFocus={(event) => { if (initialStep > 0 || choose) { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus(); } }}>
        <DialogHeader>
          <DialogTitle size="xl">{choosing ? i18n._({ id: "Edit {name}", message: "Edit {name}", values: { name: draft.name } }) : current.title}</DialogTitle>
          <DialogDescription>{choosing ? i18n._({ id: "Choose what you want to change.", message: "Choose what you want to change." }) : i18n._({ id: "Step {step} of 3 · {line}", message: "Step {step} of 3 · {line}", values: { step: step + 1, line: current.line } })}</DialogDescription>
        </DialogHeader>
        {choosing && companionId ? <EditChoice companionId={companionId} name={draft.name} onChoose={pick} /> : null}
        {choosing ? null : <Progress mode="determinate" value={((step + 1) / 3) * 100} segments={3} tone="solid" size="md" label={i18n._({ id: "Step {step} of 3", message: "Step {step} of 3", values: { step: step + 1 } })} />}
        {asking ? <DestructiveConfirm message={i18n._({ id: "Keep this draft or discard it?", message: "Keep this draft or discard it?" })} detail={i18n._({ id: "A draft with no picture can wait in your list until you come back.", message: "A draft with no picture can wait in your list until you come back." })} confirmLabel={i18n._({ id: "Discard", message: "Discard" })} busyLabel={i18n._({ id: "Discarding", message: "Discarding" })} cancelLabel={i18n._({ id: "Keep draft", message: "Keep draft" })} busy={discarding} onConfirm={() => void discard()} onCancel={leave} /> : null}
        {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
        <div hidden={step !== 0 || choosing}>
          {synthLocked ? (step === 0 ? ownedCard(() => setStep(2)) : null) : <CreateCharacterStep creating={creating} companionId={synthId ?? companionId} initialName={initialName} onDraft={onDraft} onApproved={(job) => { setSheetJob(job); setJustApproved(true); setStep(1); }} />}
        </div>
        {/* A plain box keeps the dialog scrolling when screen 2 is taller than the window; the flow dialog's flex column would otherwise squeeze its body over the footer. */}
        {step === 1 && draft.id && !choosing ? <div className="flex flex-col gap-6">{synthLocked ? ownedCard(() => setStep(2), () => setStep(0)) : <AnimateStep companionId={synthId ?? draft.id} name={draft.name} sheetJob={sheetJob} autoMake={justApproved} onBack={() => setStep(0)} onContinue={() => setStep(2)} />}</div> : null}
        {step === 2 && draft.id && !choosing ? <div className="flex flex-col gap-6"><CustomizeStep companionId={draft.id} name={draft.name} onBack={() => setStep(1)} onGoTo={setStep} /></div> : null}
      </DialogContent>
    </Dialog>
    </>
  );
}
