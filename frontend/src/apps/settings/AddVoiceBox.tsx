import { i18n } from "@lingui/core";
import { useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@maipai/ui/src/ui/tabs";
import { AddVoiceForm } from "@/apps/settings/AddVoiceForm";
import { MakeConvertedVoiceForm } from "@/apps/settings/MakeConvertedVoiceForm";
import { VoiceLibraryBrowser } from "@/apps/settings/VoiceLibraryBrowser";

export function AddVoiceBox({ onNotice }: { onNotice: (line: string) => void }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("download");
  const [busy, setBusy] = useState(false);
  return <>
    <Button type="button" onClick={() => { setOpen(true); setTab("download"); }}>{i18n._({ id: "+ Add voice", message: "+ Add voice" })}</Button>
    <Dialog open={open} onOpenChange={(value) => { if (!busy) setOpen(value); }}>
      <DialogContent variant="flow" size="xl" scroll="viewport">
        <DialogHeader><DialogTitle size="xl">{i18n._({ id: "Add voice", message: "Add voice" })}</DialogTitle><DialogDescription>{i18n._({ id: "Choose a voice to download, clone or make inspired by a recording.", message: "Choose a voice to download, clone or make inspired by a recording." })}</DialogDescription></DialogHeader>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList aria-label={i18n._({ id: "Add voice method", message: "Add voice method" })}>
            <TabsTrigger value="download">{i18n._({ id: "Download", message: "Download" })}</TabsTrigger>
            <TabsTrigger value="clone">{i18n._({ id: "Clone", message: "Clone" })}</TabsTrigger>
            <TabsTrigger value="inspired">{i18n._({ id: "Inspired", message: "Inspired" })}</TabsTrigger>
            <TabsTrigger value="trained">{i18n._({ id: "Trained", message: "Trained" })}</TabsTrigger>
          </TabsList>
          <TabsContent value="download"><VoiceLibraryBrowser onNotice={onNotice} /></TabsContent>
          <TabsContent value="clone"><AddVoiceForm canTune onBusyChange={setBusy} onCancel={() => setOpen(false)} onMade={(name) => { setOpen(false); onNotice(i18n._({ id: "{name} is ready. Test it here, then pick it for a person or a robot.", message: "{name} is ready. Test it here, then pick it for a person or a robot.", values: { name } })); }} /></TabsContent>
          <TabsContent value="inspired"><AddVoiceForm inspired canTune={false} onBusyChange={setBusy} onCancel={() => setOpen(false)} onMade={(name) => { setOpen(false); onNotice(i18n._({ id: "{name} is ready. Test it here, then pick it for a person or a robot.", message: "{name} is ready. Test it here, then pick it for a person or a robot.", values: { name } })); }} /></TabsContent>
          <TabsContent value="trained"><MakeConvertedVoiceForm onBusyChange={setBusy} onCancel={() => setOpen(false)} onMade={(name) => { setOpen(false); onNotice(i18n._({ id: "{name} is ready. Test it here or choose it for a companion.", message: "{name} is ready. Test it here or choose it for a companion.", values: { name } })); }} /></TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  </>;
}
