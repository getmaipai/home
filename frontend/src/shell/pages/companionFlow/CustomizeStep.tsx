import type { CSSProperties } from "react";
import { i18n } from "@lingui/core";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button } from "@maipai/ui/src/ui/button";
import { DialogBody, DialogFooter, DialogSection, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { Switch } from "@maipai/ui/src/ui/switch";
import { Input } from "@maipai/ui/src/ui/input";
import { SPEECH_RATES, SPEECH_SOUNDS } from "@maipai/spec/voice/ts/speechSounds.js";
import { ToggleGroup, ToggleGroupItem } from "@maipai/ui/src/ui/toggle-group";
import { PromptBar } from "@maipai/ui/src/elements/prompt-bar";
import { CompanionStage } from "@maipai/ui/src/elements/companion-stage";
import { getIcon } from "@maipai/ui/src/icons";
import { api, ApiError, type CompanionDraftPersonality, type CompanionEditable, type CompanionPersonality, type SpeechStyle } from "@/lib/api";
import { AddVoiceForm } from "@/apps/settings/AddVoiceForm";
import { playableVoices, previewIdFor, voiceChoices } from "@/lib/voice/voiceBrowserRows";
import { voicePreviewPlayer, type VoicePreviewState } from "@/lib/voice/voicePreviewPlayer";
import { lookKey } from "@/shell/pages/companionFlow/CreateCharacterStep";
import { flowErrorText } from "@/shell/pages/companionFlow/errors";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { DestructiveConfirm } from "@maipai/ui/src/primitives/DestructiveConfirm";
import { useMakingAvailability } from "@/apps/chat/useMakingAvailability";
import { PackSection } from "@/shell/pages/companionFlow/PackSection";
import { TryItChat } from "@/shell/pages/companionFlow/TryItChat";
import { PersonalityHistory } from "@/shell/pages/companionFlow/PersonalityHistory";
import { isSpeechFlavor, SPEECH_FLAVOR_DEFAULT, SpeechFlavorPicker, type SpeechFlavor } from "@/shell/pages/companionFlow/SpeechFlavorPicker";

const PERSONALITIES: () => Array<{ id: CompanionPersonality; label: string }> = () => ([
  { id: "friendly", label: i18n._({ id: "Friendly", message: "Friendly" }) }, { id: "funny", label: i18n._({ id: "Funny", message: "Funny" }) }, { id: "calm", label: i18n._({ id: "Calm", message: "Calm" }) },
  { id: "professional", label: i18n._({ id: "Professional", message: "Professional" }) }, { id: "playful", label: i18n._({ id: "Playful", message: "Playful" }) }, { id: "custom", label: i18n._({ id: "Custom", message: "Custom" }) },
]);

// The five presets differ in these five dials, so a saved companion can be matched back to its chip when it is reopened.
// Anything else (an older or hand-edited companion) reads as Custom and keeps its own dials until the person picks a chip.
const SIGNATURES: Record<Exclude<CompanionPersonality, "custom">, string> = {
  friendly: "casual|standard|curious|light|medium", funny: "casual|standard|balanced|light|high", calm: "neutral|simple|brief|none|low",
  professional: "formal|advanced|brief|none|low", playful: "casual|simple|curious|frequent|high",
};
export function guessPersonality(saved: Pick<CompanionEditable, "formality" | "complexity" | "engagement" | "filler_density" | "humor">): CompanionPersonality {
  const signature = [saved.formality, saved.complexity, saved.engagement, saved.filler_density, saved.humor].join("|");
  return (Object.entries(SIGNATURES).find(([, value]) => value === signature)?.[0] as CompanionPersonality | undefined) ?? "custom";
}

export const NOTES_MAX = 300;
export const BACKSTORY_MAX = 400;

/** SPEECH-STYLE-03: the style the form saves. A household-written filler becomes one custom entry; the hub runs the content check when it is saved. */
export function speechStyleOf(rate: string, sounds: string[], custom: string, before?: SpeechStyle): SpeechStyle {
  const text = custom.trim();
  const weights = new Map((before?.sounds ?? []).map((sound) => [sound.id, sound.weight]));
  return {
    ...(rate ? { rate: rate as NonNullable<SpeechStyle["rate"]> } : {}),
    sounds: sounds.map((id) => ({ id, weight: weights.get(id) ?? 3 })),
    custom: text ? [{ id: "custom-filler", kind: "filler", text, where: ["inline", "start"] }] : [],
  };
}

/** Screen 3, Customize Companion. Back and the way-back button on a save error are the dialog's. */
export function CustomizeStep({ companionId, name, onBack, onGoTo }: { companionId: string; name: string; onBack: () => void; onGoTo: (step: 0 | 1) => void }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const saved = useQuery({ queryKey: ["companions", companionId, "edit"], queryFn: () => api.editCompanion(companionId), retry: false });
  const look = useQuery({ queryKey: lookKey(companionId), queryFn: () => api.companionLook(companionId), retry: false });
  const voices = useQuery({ queryKey: ["stack-voices"], queryFn: api.stackVoices, retry: false });
  const [voiceId, setVoiceId] = useState("default");
  const [previewName, setPreviewName] = useState(name);
  const [personality, setPersonality] = useState<CompanionPersonality>("friendly");
  const [notes, setNotes] = useState("");
  const [backstory, setBackstory] = useState("");
  const [tagline, setTagline] = useState("");
  const [describe, setDescribe] = useState("");
  const [describeBusy, setDescribeBusy] = useState(false);
  const [palette, setPalette] = useState<string[]>([]);
  const pictureInput = useRef<HTMLInputElement>(null);
  // COMP-18: the picture that was just drafted from can also be brought to life. Only an image can start a character; a video frame only drafts words.
  const [lifeFile, setLifeFile] = useState<File | null>(null);
  const [lifeStill, setLifeStill] = useState<string | null>(null);
  const [lifeBusy, setLifeBusy] = useState(false);
  const [lifeAsking, setLifeAsking] = useState(false);
  const pictures = useMakingAvailability("image"), clips = useMakingAvailability("video");
  const lifeReason = pictures.reason ?? clips.reason;
  const [draftDials, setDraftDials] = useState<{ formality: CompanionEditable["formality"]; complexity: CompanionEditable["complexity"]; engagement: CompanionEditable["engagement"]; filler_density: CompanionEditable["filler_density"] } | null>(null);
  // COMP-19: null until the saved word is read or one is picked; nothing is sent while it is null, so an untouched companion keeps its record as it is.
  const [flavor, setFlavor] = useState<SpeechFlavor | null>(null);
  const [pins, setPins] = useState<{ dials: string[]; examples: string[] }>({ dials: [], examples: [] });
  const [pinError, setPinError] = useState("");
  // SPEECH-STYLE-03: the spoken sounds (rate, master-list picks, one household-written filler). Adults only; a minor's form never shows them.
  const [speechRate, setSpeechRate] = useState<string>("");
  const [speechSounds, setSpeechSounds] = useState<string[]>([]);
  const [customSound, setCustomSound] = useState("");
  const [cloning, setCloning] = useState(false);
  const [cloneBusy, setCloneBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<VoicePreviewState>(voicePreviewPlayer.getState());
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ text: string; back: "look" | "animations" | null }>({ text: "", back: null });
  const seeded = useRef(false);
  const Mic = getIcon("mic"), Heart = getIcon("heart"), Book = getIcon("book"), Sparkles = getIcon("sparkles"), Back = getIcon("arrow-left");

  // An existing companion opens with what it has: its voice, the chip its dials match, its style notes and its backstory.
  useEffect(() => {
    if (seeded.current || !saved.data) return;
    seeded.current = true;
    // A draft has none of these fields yet; an older companion may lack some.
    const data = saved.data, behavior = data.behavior ?? [], text = data.backstory ?? "";
    setVoiceId(data.voice_id || "default");
    setPersonality(data.status === "draft" && behavior.length === 0 && !text ? "friendly" : guessPersonality(data));
    setNotes(behavior.join(" ").slice(0, NOTES_MAX));
    setBackstory(text.slice(0, BACKSTORY_MAX));
    setTagline(data.tagline ?? "");
    setFlavor(isSpeechFlavor(data.speech_flavor) ? data.speech_flavor : null);
    setPins(data.synth?.pins ?? { dials: [], examples: [] });
    setSpeechRate(data.speech_style?.rate ?? "");
    setSpeechSounds((data.speech_style?.sounds ?? []).map((sound) => sound.id));
    setCustomSound(data.speech_style?.custom?.[0]?.text ?? "");
  }, [saved.data]);
  useEffect(() => { const unsubscribe = voicePreviewPlayer.subscribe(setPreview); return () => { unsubscribe(); voicePreviewPlayer.stop(); }; }, []);

  const list = voices.data?.voices ?? [];
  const choices = list.length ? voiceChoices(playableVoices(list), voiceId, [voiceId]) : null;
  const selectedValue = choices?.selected.value ?? voiceId;
  const previewId = choices ? previewIdFor(choices.selected, list) : null;
  const playing = previewId !== null && preview.voiceId === previewId;
  const portrait = look.data?.versions.find((v) => v.id === (look.data?.rest ?? ""))?.url ?? look.data?.versions[look.data.versions.length - 1]?.url ?? null;
  const loading = saved.isLoading;
  const dialRows = [
    { key: "formality", label: i18n._({ id: "Formality", message: "Formality" }), value: saved.data?.formality },
    { key: "complexity", label: i18n._({ id: "Complexity", message: "Complexity" }), value: saved.data?.complexity },
    { key: "engagement", label: i18n._({ id: "Engagement", message: "Engagement" }), value: saved.data?.engagement },
    { key: "filler_density", label: i18n._({ id: "Filler density", message: "Filler density" }), value: saved.data?.filler_density },
    { key: "clock_style", label: i18n._({ id: "Clock style", message: "Clock style" }), value: saved.data?.clock_style },
    { key: "hedging", label: i18n._({ id: "Hedging", message: "Hedging" }), value: saved.data?.hedging },
    { key: "humor", label: i18n._({ id: "Humor", message: "Humor" }), value: saved.data?.humor },
    { key: "warmth", label: i18n._({ id: "Warmth", message: "Warmth" }), value: saved.data?.warmth },
    { key: "initiative", label: i18n._({ id: "Initiative", message: "Initiative" }), value: saved.data?.initiative },
  ];
  const examples = [...new Set([...(saved.data?.examples ?? []), ...(saved.data?.examples_child ?? []), ...(saved.data?.examples_teen ?? []), ...(saved.data?.examples_adult ?? [])])];

  async function togglePin(kind: "dials" | "examples", value: string) {
    const current = pins;
    const next = { ...current, [kind]: current[kind].includes(value) ? current[kind].filter((item) => item !== value) : [...current[kind], value] };
    setPins(next); setPinError("");
    try {
      await api.updateCompanion(companionId, { pins: next });
      await client.invalidateQueries({ queryKey: ["companions", companionId, "edit"] });
    } catch (e) {
      setPins(current);
      setPinError(flowErrorText(e));
    }
  }

  function chooseSource(next: string) {
    if (next === "clone") { setNotice(""); setCloning(true); }
  }
  async function generate() {
    setError({ text: "", back: null }); setGenerating(true);
    try {
      const hint = notes.trim() || (personality === "custom" ? "" : `${personality.charAt(0).toUpperCase()}${personality.slice(1)}`);
      const result = await api.generateCompanionBackstory(companionId, hint ? { hint: hint.slice(0, 300) } : {});
      setBackstory(result.text.slice(0, BACKSTORY_MAX));
    } catch (e) { setError({ text: flowErrorText(e), back: null }); } finally { setGenerating(false); }
  }
  async function draftFromPicture(file: File) {
    setDescribeBusy(true); setError({ text: "", back: null });
    try {
      const form = new FormData(); form.append("image", file);
      const { draft } = await api.describeCompanionPicture(form);
      setTagline(draft?.tagline ?? "");
      setDraftDials({ formality: draft?.formality ?? "neutral", complexity: draft?.complexity ?? "standard", engagement: draft?.engagement ?? "balanced", filler_density: draft?.filler_density ?? "light" });
      setPalette(draft?.palette ?? []);
      setPersonality("custom");
      if (draft?.display_name) setPreviewName(draft.display_name);
      setLifeFile(file.type.startsWith("image/") ? file : null); setLifeStill(null); setLifeAsking(false);
    } catch (e) { setError({ text: flowErrorText(e), back: null }); } finally { setDescribeBusy(false); if (pictureInput.current) pictureInput.current.value = ""; }
  }
  /** One press: keep the picture as the starting picture, then the existing talking-character job starts from it (PackSection takes over). */
  async function bringToLife() {
    if (!lifeFile) return;
    setLifeBusy(true); setLifeAsking(false); setError({ text: "", back: null });
    try {
      const form = new FormData(); form.append("image", lifeFile);
      const added = await api.uploadCompanionLook(companionId, form);
      if (!added?.id) throw new ApiError(i18n._({ id: "That picture could not be added. Try again.", message: "That picture could not be added. Try again." }), 422);
      await api.setCompanionLookRest(companionId, added.id);
      await client.invalidateQueries({ queryKey: lookKey(companionId) });
      setLifeStill(added.id);
    } catch (e) { setError({ text: flowErrorText(e), back: null }); } finally { setLifeBusy(false); }
  }
  async function draftPersonality() {
    setDescribeBusy(true); setError({ text: "", back: null });
    try {
      const { draft } = await api.describeCompanion(describe.trim());
      setTagline(draft.tagline);
      setNotes(draft.behavior.join(" ").slice(0, NOTES_MAX));
      setDraftDials({ formality: draft.formality, complexity: draft.complexity, engagement: draft.engagement, filler_density: draft.filler_density });
      setPersonality("custom");
      setPreviewName(draft.display_name);
    } catch (e) { setError({ text: flowErrorText(e), back: null }); } finally { setDescribeBusy(false); }
  }
  /** What Save writes and what Try it sends unsaved: one builder, so the practice chat is the personality that would be saved. */
  function personalityBody(): CompanionDraftPersonality {
    return { voice_id: selectedValue, personality, ...(flavor ? { speech_flavor: flavor } : {}), ...(notes.trim() ? { style_notes: notes.trim() } : {}), ...(backstory.trim() ? { backstory: backstory.trim() } : {}), ...(personality === "custom" && tagline.trim() ? { tagline: tagline.trim() } : {}), ...(personality === "custom" && draftDials ? { ...draftDials, behavior: notes.split(/\s*\n\s*/).filter(Boolean).slice(0, 4) } : {}) };
  }
  async function save() {
    setError({ text: "", back: null }); setSaving(true);
    try {
      if (saved.data?.speech_style_editable) await api.updateCompanion(companionId, { speech_style: speechStyleOf(speechRate, speechSounds, customSound, saved.data.speech_style) });
      await api.saveCompanion(companionId, { ...personalityBody(), voice_id: selectedValue });
      await Promise.all([client.invalidateQueries({ queryKey: ["companions"] }), client.invalidateQueries({ queryKey: ["companions", companionId, "edit"] })]);
      navigate("/companions");
    } catch (e) {
      setError({ text: flowErrorText(e), back: e instanceof ApiError ? e.goBackTo ?? null : null });
      setSaving(false);
    }
  }

  return (
    <>
    <DialogBody columns="two">
      <div className="flex flex-col gap-6">
        <DialogSection title={i18n._({ id: "Voice", message: "Voice" })} icon={<Mic aria-hidden="true" />}>
          <ToggleGroup type="single" variant="segmented" fill value="choose" onValueChange={chooseSource} aria-label={i18n._({ id: "Voice source", message: "Voice source" })}>
            <ToggleGroupItem value="choose">{i18n._({ id: "Choose Voice", message: "Choose Voice" })}</ToggleGroupItem>
            <ToggleGroupItem value="clone">{i18n._({ id: "Create / Clone", message: "Create / Clone" })}</ToggleGroupItem>
          </ToggleGroup>
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate" data-testid="voice-name">{choices?.options.find((option) => option.value === selectedValue)?.label ?? i18n._({ id: "Loading voices", message: "Loading voices" })}</p>
            <Button variant="outline" shape="pill" disabled={!previewId || (playing && preview.busy)} onClick={() => playing ? voicePreviewPlayer.stop() : previewId && void voicePreviewPlayer.start(previewId)}>{playing && !preview.busy ? i18n._({ id: "Stop", message: "Stop" }) : i18n._({ id: "Preview", message: "Preview" })}</Button>
          </div>
          {voices.isError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={flowErrorText(voices.error)} /> : null}
          {choices?.notice ? <p className="text-sm text-muted-foreground">{choices.notice}</p> : null}
          {choices && choices.options.length === 1 ? <p className="text-body text-muted-foreground">{i18n._({ id: "This voice engine has one built-in voice. To give this synth another voice, choose Create / Clone and add one from a short recording.", message: "This voice engine has one built-in voice. To give this synth another voice, choose Create / Clone and add one from a short recording." })}</p> : null}
          {preview.error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={preview.error} /> : null}
          {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
        </DialogSection>
        <DialogSection title={i18n._({ id: "Personality", message: "Personality" })} icon={<Heart aria-hidden="true" />}>
          <Textarea aria-label={i18n._({ id: "Describe the personality", message: "Describe the personality" })} shape="rounded" maxLength={500} value={describe} onChange={(event) => setDescribe(event.target.value)} placeholder={i18n._({ id: "Describe the synth you have in mind", message: "Describe the synth you have in mind" })} />
          <Button variant="secondary" shape="pill" disabled={!describe.trim() || describeBusy || loading} onClick={() => void draftPersonality()}>{describeBusy ? i18n._({ id: "Drafting", message: "Drafting" }) : i18n._({ id: "Draft", message: "Draft" })}</Button>
          <input ref={pictureInput} type="file" hidden aria-label={i18n._({ id: "Choose a picture or short video", message: "Choose a picture or short video" })} accept="image/png,image/jpeg,image/webp,video/mp4" onChange={(event) => { const file = event.target.files?.[0]; if (file) void draftFromPicture(file); }} />
          <Button variant="outline" shape="pill" disabled={describeBusy || loading} onClick={() => pictureInput.current?.click()}>{i18n._({ id: "Make from a picture", message: "Make from a picture" })}</Button>
          {lifeFile && !lifeStill ? (
            <Button shape="pill" disabled={lifeBusy || describeBusy || loading || Boolean(lifeReason)} title={lifeReason ?? undefined} onClick={() => look.data?.rest ? setLifeAsking(true) : void bringToLife()}>{lifeBusy ? i18n._({ id: "Adding the picture", message: "Adding the picture" }) : i18n._({ id: "Bring it to life", message: "Bring it to life" })}</Button>
          ) : null}
          {lifeAsking ? <DestructiveConfirm message={i18n._({ id: "Use this picture as the starting picture?", message: "Use this picture as the starting picture?" })} detail={i18n._({ id: "It replaces the current starting picture, and the animations made from the old one are made again.", message: "It replaces the current starting picture, and the animations made from the old one are made again." })} confirmLabel={i18n._({ id: "Use this picture", message: "Use this picture" })} busyLabel={i18n._({ id: "Adding the picture", message: "Adding the picture" })} cancelLabel={i18n._({ id: "Keep the current one", message: "Keep the current one" })} busy={lifeBusy} onConfirm={() => void bringToLife()} onCancel={() => setLifeAsking(false)} /> : null}
          {palette.length ? <div className="flex items-center gap-2" aria-label={i18n._({ id: "Colours from the picture", message: "Colours from the picture" })}>{palette.map((hex) => <span key={hex} role="img" aria-label={hex} title={hex} className="size-6 rounded-full border border-border bg-(--swatch)" style={{ "--swatch": hex } as CSSProperties} />)}</div> : null}
          <Input aria-label={i18n._({ id: "Tagline", message: "Tagline" })} maxLength={80} value={tagline} onChange={(event) => setTagline(event.target.value)} placeholder={i18n._({ id: "A short description", message: "A short description" })} />
          {draftDials ? <div className="flex flex-col gap-3">{(["formality", "complexity", "engagement", "filler_density"] as const).map((key) => {
            const options = key === "formality" ? ["casual", "neutral", "formal"] : key === "complexity" ? ["simple", "standard", "advanced"] : key === "engagement" ? ["brief", "balanced", "curious"] : ["none", "light", "frequent"];
            return <div key={key} className="flex items-center justify-between gap-3 text-body"><span>{key.replaceAll("_", " ")}</span><ToggleGroup type="single" variant="chip" value={draftDials[key]} onValueChange={(value) => { if (value) setDraftDials((current) => current ? { ...current, [key]: value } : current); }} aria-label={key.replaceAll("_", " ")}>{options.map((option) => <ToggleGroupItem key={option} value={option}>{option}</ToggleGroupItem>)}</ToggleGroup></div>;
          })}</div> : null}
          <ToggleGroup type="single" variant="chip" wrap value={personality} onValueChange={(next) => { if (next) setPersonality(next as CompanionPersonality); }} aria-label={i18n._({ id: "Personality", message: "Personality" })}>
            {PERSONALITIES().map((item) => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
          </ToggleGroup>
          <SpeechFlavorPicker value={flavor ?? SPEECH_FLAVOR_DEFAULT} onChange={setFlavor} disabled={loading || saving} />
          {/* ONE-COMPOSER-2026-11-13: the notes are the kit composer; the voice is a chip in it (it was a Select), and the notes seed the backstory. */}
          <PromptBar label={i18n._({ id: "Personality notes", message: "Personality notes" })} value={notes} onValueChange={setNotes} maxLength={NOTES_MAX} layout="chat" shape="pill" accent="create" mode="notes"
            modes={[{ id: "notes", label: i18n._({ id: "Personality", message: "Personality" }), icon: "heart", tools: ["clear"],
              placeholder: i18n._({ id: "How should your synth behave, speak, and interact? (Optional)", message: "How should your synth behave, speak, and interact? (Optional)" }),
              primaryLabel: generating ? i18n._({ id: "Writing", message: "Writing" }) : i18n._({ id: "Write backstory", message: "Write backstory" }),
              chips: [{ id: "voice", label: i18n._({ id: "Voice", message: "Voice" }), group: i18n._({ id: "Voice", message: "Voice" }), value: selectedValue, onValueChange: (value) => setVoiceId(String(value)),
                options: choices?.options ?? [{ value: selectedValue, label: i18n._({ id: "Loading voices", message: "Loading voices" }) }], ...(choices ? {} : { disabledReason: i18n._({ id: "Loading voices", message: "Loading voices" }) }) }] }]}
            busy={generating || loading} onSubmit={() => void generate()} />
        </DialogSection>
        {lifeStill ? <PackSection companionId={companionId} stillId={lifeStill} autoStart /> : null}
        <DialogSection title={i18n._({ id: "Style", message: "Style" })}>
          <div className="flex flex-col gap-3">
            <p className="text-sm font-medium">{i18n._({ id: "Dials", message: "Dials" })}</p>
            {dialRows.map(({ key, label, value }) => <div key={key} className="flex items-center justify-between gap-3">
              <span className="text-sm">{label}: {value ?? ""}</span>
              <Switch aria-label={i18n._({ id: "Pin dial: {dial}", message: "Pin dial: {dial}", values: { dial: label } })} checked={pins.dials.includes(key)} disabled={!saved.data || saving} onCheckedChange={() => void togglePin("dials", key)} />
            </div>)}
            <p className="text-sm font-medium">{i18n._({ id: "Examples", message: "Examples" })}</p>
            {examples.map((phrase) => <div key={phrase} className="flex items-start justify-between gap-3">
              <div className="min-w-0"><p className="text-sm">{phrase}</p>{saved.data?.synth?.phrase_sources[phrase] ? <p className="text-xs text-muted-foreground">{saved.data.synth.phrase_sources[phrase]}</p> : null}</div>
              <Switch aria-label={i18n._({ id: "Pin example: {phrase}", message: "Pin example: {phrase}", values: { phrase } })} checked={pins.examples.includes(phrase)} disabled={!saved.data || saving || phrase.length > 60} onCheckedChange={() => void togglePin("examples", phrase)} />
              {phrase.length > 60 ? <p className="text-xs text-muted-foreground">{i18n._({ id: "This example is too long to pin. Shorten it to 60 characters or fewer.", message: "This example is too long to pin. Shorten it to 60 characters or fewer." })}</p> : null}
            </div>)}
            {pinError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={pinError} /> : null}
          </div>
        </DialogSection>
        {saved.data?.speech_style_editable ? <DialogSection title={i18n._({ id: "Speech sounds", message: "Speech sounds" })} icon={<Mic aria-hidden="true" />}>
          <p className="text-body text-muted-foreground">{i18n._({ id: "Small sounds like \"um\" or \"no way\" added when this synth speaks aloud. The written chat never shows them, and children and teens never hear them.", message: "Small sounds like \"um\" or \"no way\" added when this synth speaks aloud. The written chat never shows them, and children and teens never hear them." })}</p>
          <ToggleGroup type="single" variant="chip" wrap value={speechRate} onValueChange={(next) => setSpeechRate(next)} aria-label={i18n._({ id: "How often", message: "How often" })}>
            {SPEECH_RATES.map((rate) => <ToggleGroupItem key={rate} value={rate}>{rate.charAt(0).toUpperCase() + rate.slice(1)}</ToggleGroupItem>)}
          </ToggleGroup>
          <ToggleGroup type="multiple" variant="chip" wrap value={speechSounds} onValueChange={setSpeechSounds} aria-label={i18n._({ id: "Sounds it may say", message: "Sounds it may say" })}>
            {SPEECH_SOUNDS.map((sound) => <ToggleGroupItem key={sound.id} value={sound.id}>{sound.kind === "tag" ? sound.text : sound.text.replace(/[,.!?]+$/, "")}</ToggleGroupItem>)}
          </ToggleGroup>
          <Input aria-label={i18n._({ id: "Your own filler word", message: "Your own filler word" })} maxLength={40} value={customSound} onChange={(event) => setCustomSound(event.target.value)} placeholder={i18n._({ id: "Your own filler, like \"so yeah,\" (optional)", message: "Your own filler, like \"so yeah,\" (optional)" })} />
        </DialogSection> : null}
        <DialogSection title={i18n._({ id: "Backstory", message: "Backstory" })} icon={<Book aria-hidden="true" />} aside={<Button variant="secondary" shape="pill" disabled={generating || loading} onClick={() => void generate()}><Sparkles aria-hidden="true" />{generating ? i18n._({ id: "Writing", message: "Writing" }) : i18n._({ id: "Generate", message: "Generate" })}</Button>}>
          <Textarea aria-label={i18n._({ id: "Backstory", message: "Backstory" })} shape="rounded" maxLength={BACKSTORY_MAX} value={backstory} onChange={(e) => setBackstory(e.target.value)} placeholder={i18n._({ id: "Who is your synth? Describe their history, experiences, interests, occupation, relationships, and personal story...", message: "Who is your synth? Describe their history, experiences, interests, occupation, relationships, and personal story..." })} />
          <p className="text-sm text-muted-foreground">{i18n._({ id: "Generate a suggested backstory or write your own. You can edit it anytime.", message: "Generate a suggested backstory or write your own. You can edit it anytime." })}</p>
        </DialogSection>
      </div>
      <DialogSection title={i18n._({ id: "Synth Preview", message: "Synth Preview" })} aside={previewName}>
        <CompanionStage surface="panel" frame="strong" transparency="checker" name={previewName || i18n._({ id: "Your synth", message: "Your synth" })} mode="idle" showHeader={false} talk={null}
          character={portrait ? <img src={portrait} alt={i18n._({ id: "{name}, synth preview", message: "{name}, synth preview", values: { name: name || i18n._({ id: "Your synth", message: "Your synth" }) } })} draggable={false} className="aspect-square max-h-96 w-full object-contain" /> : <p className="p-6 text-center text-muted-foreground">{i18n._({ id: "Your synth will appear here", message: "Your synth will appear here" })}</p>}
          actions={[
            { id: "test", label: i18n._({ id: "Test Conversation", message: "Test Conversation" }), onSelect: () => { window.open(`/chat?try=${encodeURIComponent(companionId)}`, "_blank", "noopener"); } },
            { id: "save", label: saving ? i18n._({ id: "Saving", message: "Saving" }) : i18n._({ id: "Save Synth", message: "Save Synth" }), primary: true, disabled: saving || loading, onSelect: () => void save() },
          ]} />
        <TryItChat companionId={companionId} name={previewName} draft={personalityBody} disabled={loading || saving} />
        <PersonalityHistory companionId={companionId} onRestored={() => { seeded.current = false; void client.invalidateQueries({ queryKey: ["companions"] }); }} />
        {error.text ? <div className="flex flex-col gap-2">
          <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error.text} />
          {error.back ? <Button variant="outline" shape="pill" onClick={() => onGoTo(error.back === "look" ? 0 : 1)}>{error.back === "look" ? i18n._({ id: "Go to Create Character", message: "Go to Create Character" }) : i18n._({ id: "Go to Animate Character", message: "Go to Animate Character" })}</Button> : null}
        </div> : null}
      </DialogSection>
    </DialogBody>
    <DialogFooter align="between">
      <Button variant="outline" shape="pill" onClick={onBack}><Back aria-hidden="true" />{i18n._({ id: "Back", message: "Back" })}</Button>
      <span className="text-sm text-muted-foreground">{i18n._({ id: "All settings can be changed later.", message: "All settings can be changed later." })}</span>
    </DialogFooter>
    <Dialog open={cloning} onOpenChange={(open) => { if (!cloneBusy) setCloning(open); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{i18n._({ id: "Add a voice", message: "Add a voice" })}</DialogTitle>
          <DialogDescription>{i18n._({ id: "Make a voice from a WAV, MP3 or FLAC recording of 6 to 30 seconds. Everyone in the home can pick it, and so can a robot.", message: "Make a voice from a WAV, MP3 or FLAC recording of 6 to 30 seconds. Everyone in the home can pick it, and so can a robot." })}</DialogDescription>
        </DialogHeader>
        <AddVoiceForm onBusyChange={setCloneBusy} onCancel={() => setCloning(false)} onMade={(made) => { setCloning(false); setNotice(i18n._({ id: "{made} is ready. Pick it from the list and press Preview to hear it.", message: "{made} is ready. Pick it from the list and press Preview to hear it.", values: { made } })); void client.invalidateQueries({ queryKey: ["stack-voices"] }); }} />
      </DialogContent>
    </Dialog>
    </>
  );
}
