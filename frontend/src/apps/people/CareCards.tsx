import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { Switch } from "@maipai/ui/src/ui/switch";
import { Alert, AlertDescription } from "@maipai/ui/src/ui/alert";
import { Label } from "@maipai/ui/src/dashboard/components/ui/label";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogSection, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { careApi, type CareSubject, type CareValues } from "@/lib/careCards";
import { errorLine } from "@/lib/hubReachability";

const lines = (text: string): string[] => text.split("\n").map((line) => line.trim().slice(0, 200)).filter(Boolean).slice(0, 50);
const EMPTY_CONTACT = { name: "", phone: "", relation: "" };

const LISTS = () => [
  { key: "allergies" as const, label: i18n._({ id: "Allergies", message: "Allergies" }) },
  { key: "conditions" as const, label: i18n._({ id: "Medical conditions", message: "Medical conditions" }) },
  { key: "medicines" as const, label: i18n._({ id: "Medicines", message: "Medicines" }) },
];

function statusLine(subject: CareSubject): string {
  if (!subject.card) return i18n._({ id: "No card yet", message: "No card yet" });
  return subject.card.shared
    ? i18n._({ id: "Shared with everyone at home", message: "Shared with everyone at home" })
    : i18n._({ id: "Saved, not shared", message: "Saved, not shared" });
}

/** CARE-CARD-01: the Family page's emergency cards. The hub decides who is listed, who may read and who may write. */
export function CareCards() {
  const query = useQuery({ queryKey: ["care-cards"], queryFn: careApi.list, retry: false });
  const [openId, setOpenId] = useState<string | null>(null);
  const subjects = Array.isArray(query.data) ? query.data : [];
  const open = subjects.find((subject) => subject.id === openId);
  if (subjects.length === 0 && !query.isError) return null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="family-care-heading">
      <h2 id="family-care-heading" className="text-section">{i18n._({ id: "Emergency cards", message: "Emergency cards" })}</h2>
      {query.isError ? <Alert variant="destructive"><AlertDescription>{errorLine(query.error, i18n._({ id: "Could not load the emergency cards. Check the connection and try again.", message: "Could not load the emergency cards. Check the connection and try again." }))}</AlertDescription></Alert> : null}
      <ItemGroup variant="card">
        {subjects.map((subject) => (
          <Item key={subject.id} size="setting">
            <ItemContent><ItemTitle>{subject.name}</ItemTitle><ItemDescription>{statusLine(subject)}</ItemDescription></ItemContent>
            <ItemActions><Button variant="outline" onClick={() => setOpenId(subject.id)} aria-label={i18n._({ id: "Open {name}'s emergency card", message: "Open {name}'s emergency card", values: { name: subject.name } })}>{i18n._({ id: "Open", message: "Open" })}</Button></ItemActions>
          </Item>
        ))}
      </ItemGroup>
      <Dialog open={Boolean(open)} onOpenChange={(next) => { if (!next) setOpenId(null); }}>
        <DialogContent scroll="body">{open ? <CareCardForm key={open.id} subject={open} onClose={() => setOpenId(null)} /> : null}</DialogContent>
      </Dialog>
    </section>
  );
}

function CareCardForm({ subject, onClose }: { subject: CareSubject; onClose: () => void }) {
  const queryClient = useQueryClient();
  const card = subject.card;
  const [text, setText] = useState({ allergies: card?.allergies.join("\n") ?? "", conditions: card?.conditions.join("\n") ?? "", medicines: card?.medicines.join("\n") ?? "" });
  const [contacts, setContacts] = useState(card?.contacts.length ? card.contacts.map((c) => ({ name: c.name, phone: c.phone, relation: c.relation ?? "" })) : [EMPTY_CONTACT]);
  const [clinician, setClinician] = useState({ name: card?.clinician?.name ?? "", phone: card?.clinician?.phone ?? "" });
  const [notes, setNotes] = useState(card?.notes ?? "");
  const [shared, setShared] = useState(card?.shared ?? false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const edit = subject.can_edit;
  const halfFilled = contacts.some((c) => Boolean(c.name.trim()) !== Boolean(c.phone.trim()));
  const doctorLabel = subject.kind === "pet" ? i18n._({ id: "Vet", message: "Vet" }) : i18n._({ id: "Doctor", message: "Doctor" });

  async function run(action: () => Promise<unknown>, fallback: string): Promise<void> {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: ["care-cards"] });
      onClose();
    } catch (error) {
      setProblem(errorLine(error, fallback));
      setBusy(false);
    }
  }
  const values = (): CareValues => ({
    shared,
    allergies: lines(text.allergies), conditions: lines(text.conditions), medicines: lines(text.medicines),
    contacts: contacts.filter((c) => c.name.trim() && c.phone.trim()).map((c) => ({ name: c.name.trim(), phone: c.phone.trim(), relation: c.relation.trim() || null })),
    clinician: clinician.name.trim() ? { name: clinician.name.trim(), phone: clinician.phone.trim() || null } : null,
    notes: notes.trim() || null,
  });
  const setContact = (at: number, key: keyof typeof EMPTY_CONTACT, value: string) => setContacts((rows) => rows.map((row, i) => i === at ? { ...row, [key]: value } : row));

  return (
    <>
        <DialogHeader><DialogTitle>{i18n._({ id: "{name}'s emergency card", message: "{name}'s emergency card", values: { name: subject.name } })}</DialogTitle></DialogHeader>
        <DialogBody>
          <DialogDescription>{edit
            ? i18n._({ id: "For an emergency. Only what you type here is saved, and the assistant never reads it.", message: "For an emergency. Only what you type here is saved, and the assistant never reads it." })
            : i18n._({ id: "For an emergency. You can read this card but not change it.", message: "For an emergency. You can read this card but not change it." })}</DialogDescription>
          {edit ? <>
            {LISTS().map((list) => <DialogSection key={list.key} title={list.label}>
              <Textarea aria-label={list.label} shape="rounded" rows={2} minRows={2} placeholder={i18n._({ id: "One on each line", message: "One on each line" })} value={text[list.key]} onChange={(event) => setText((old) => ({ ...old, [list.key]: event.target.value }))} />
            </DialogSection>)}
            <DialogSection title={i18n._({ id: "Who to call", message: "Who to call" })}>
              {contacts.map((contact, at) => <div key={at} className="flex flex-col gap-2 sm:flex-row">
                <Input aria-label={i18n._({ id: "Contact name", message: "Contact name" })} placeholder={i18n._({ id: "Name", message: "Name" })} maxLength={200} value={contact.name} onChange={(event) => setContact(at, "name", event.target.value)} />
                <Input aria-label={i18n._({ id: "Contact phone", message: "Contact phone" })} placeholder={i18n._({ id: "Phone", message: "Phone" })} type="tel" maxLength={60} value={contact.phone} onChange={(event) => setContact(at, "phone", event.target.value)} />
                <Input aria-label={i18n._({ id: "Contact relation", message: "Contact relation" })} placeholder={i18n._({ id: "Relation", message: "Relation" })} maxLength={100} value={contact.relation} onChange={(event) => setContact(at, "relation", event.target.value)} />
              </div>)}
              {halfFilled ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "Each contact needs both a name and a phone number.", message: "Each contact needs both a name and a phone number." })}</p> : null}
              <div><Button variant="secondary" disabled={contacts.length >= 20} onClick={() => setContacts((rows) => [...rows, EMPTY_CONTACT])}>{i18n._({ id: "Add a contact", message: "Add a contact" })}</Button></div>
            </DialogSection>
            <DialogSection title={doctorLabel}>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input aria-label={i18n._({ id: "{role} name", message: "{role} name", values: { role: doctorLabel } })} placeholder={i18n._({ id: "Name", message: "Name" })} maxLength={200} value={clinician.name} onChange={(event) => setClinician((old) => ({ ...old, name: event.target.value }))} />
                <Input aria-label={i18n._({ id: "{role} phone", message: "{role} phone", values: { role: doctorLabel } })} placeholder={i18n._({ id: "Phone", message: "Phone" })} type="tel" maxLength={60} value={clinician.phone} onChange={(event) => setClinician((old) => ({ ...old, phone: event.target.value }))} />
              </div>
            </DialogSection>
            <DialogSection title={i18n._({ id: "Notes", message: "Notes" })}>
              <Textarea aria-label={i18n._({ id: "Notes", message: "Notes" })} shape="rounded" rows={3} minRows={3} maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} />
            </DialogSection>
            <Label htmlFor="care-shared"><Switch id="care-shared" checked={shared} onCheckedChange={setShared} />{i18n._({ id: "Let everyone at home read this card", message: "Let everyone at home read this card" })}</Label>
          </> : <CareCardView subject={subject} doctorLabel={doctorLabel} />}
          {problem ? <Alert variant="destructive"><AlertDescription>{problem}</AlertDescription></Alert> : null}
        </DialogBody>
        <DialogFooter>
          {edit && card ? <Button variant="outline" disabled={busy} onClick={() => { if (confirming) void run(() => careApi.remove(subject.id), i18n._({ id: "Could not delete the card. Check the connection and try again.", message: "Could not delete the card. Check the connection and try again." })); else setConfirming(true); }}>{confirming ? i18n._({ id: "Yes, delete this card", message: "Yes, delete this card" }) : i18n._({ id: "Delete card", message: "Delete card" })}</Button> : null}
          <Button variant="outline" disabled={busy} onClick={onClose}>{edit ? i18n._({ id: "Cancel", message: "Cancel" }) : i18n._({ id: "Close", message: "Close" })}</Button>
          {edit ? <Button disabled={busy || halfFilled} onClick={() => void run(() => careApi.save(subject.id, values()), i18n._({ id: "Could not save the card. Check the connection and try again.", message: "Could not save the card. Check the connection and try again." }))}>{busy ? i18n._({ id: "Saving…", message: "Saving…" }) : i18n._({ id: "Save card", message: "Save card" })}</Button> : null}
        </DialogFooter>
    </>
  );
}

function CareCardView({ subject, doctorLabel }: { subject: CareSubject; doctorLabel: string }) {
  const card = subject.card;
  if (!card) return <p className="text-body">{i18n._({ id: "No card yet", message: "No card yet" })}</p>;
  return <>
    {LISTS().filter((list) => card[list.key].length > 0).map((list) => <DialogSection key={list.key} title={list.label}><p className="whitespace-pre-line text-body">{card[list.key].join("\n")}</p></DialogSection>)}
    {card.contacts.length > 0 ? <DialogSection title={i18n._({ id: "Who to call", message: "Who to call" })}>
      {card.contacts.map((contact) => <p key={`${contact.name}${contact.phone}`} className="text-body">{[contact.name, contact.relation].filter(Boolean).join(", ")}: <a className="text-primary underline" href={`tel:${contact.phone}`}>{contact.phone}</a></p>)}
    </DialogSection> : null}
    {card.clinician ? <DialogSection title={doctorLabel}><p className="text-body">{[card.clinician.name, card.clinician.phone].filter(Boolean).join(": ")}</p></DialogSection> : null}
    {card.notes ? <DialogSection title={i18n._({ id: "Notes", message: "Notes" })}><p className="whitespace-pre-line text-body">{card.notes}</p></DialogSection> : null}
  </>;
}
