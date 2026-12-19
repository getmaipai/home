import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { api } from "@/lib/api";
import { useHubMutation } from "@/lib/useHubMutation";

const barkKeys = ["notifications.bark.device_key", "notifications.bark.encryption_key"];
export function BarkSettings({ personId, canSetServer }: { personId: string; canSetServer: boolean }) {
  const queryClient = useQueryClient();
  const household = useQuery({ queryKey: ["settings-values", "household"], queryFn: () => api.settingsValues("household"), enabled: canSetServer });
  const personal = useQuery({ queryKey: ["settings-values", `person:${personId}`], queryFn: () => api.settingsValues(`person:${personId}`) });
  const [server, setServer] = useState<string | null>(null);
  const [device, setDevice] = useState("");
  const [key, setKey] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const action = useHubMutation({ verb: "save the Bark settings", mutationFn: async () => {
    const address = server ?? String(household.data?.find((row) => row.key === "notifications.bark.server")?.value ?? "");
    if (canSetServer) await api.setSetting("household", "notifications.bark.server", address);
    if (device) await api.setSetting(`person:${personId}`, barkKeys[0]!, device);
    if (key) await api.setSetting(`person:${personId}`, barkKeys[1]!, key);
    setDevice(""); setKey("");
    await Promise.all([queryClient.invalidateQueries({ queryKey: ["settings-values", "household"] }), queryClient.invalidateQueries({ queryKey: ["settings-values", `person:${personId}`] })]);
    setMessage(i18n._({ id: "Bark settings saved.", message: "Bark settings saved." }));
  } });
  const testPush = useHubMutation({ verb: "send the Bark test", mutationFn: api.barkTest, onSuccess: (result) => setMessage(result.sent ? i18n._({ id: "Test push sent. Check your phone.", message: "Test push sent. Check your phone." }) : i18n._({ id: "Home could not send the test. Check Repairs.", message: "Home could not send the test. Check Repairs." })) });
  const isSet = (settingKey: string) => personal.data?.find((row) => row.key === settingKey)?.isSet === true;
  return <section className="grid gap-3">
    <p>{i18n._({ id: "Connect your Bark app to your self-hosted Bark server. Registration needs your home network; pushes are delivered through Apple wherever your phone is.", message: "Connect your Bark app to your self-hosted Bark server. Registration needs your home network; pushes are delivered through Apple wherever your phone is." })}</p>
    <p>{i18n._({ id: "In the Bark app, choose AES-256 and CBC. Home encrypts every push with AES-256-CBC; it sends no title or message in clear.", message: "In the Bark app, choose AES-256 and CBC. Home encrypts every push with AES-256-CBC; it sends no title or message in clear." })}</p>
    {canSetServer ? <div className="grid gap-1"><Label htmlFor="bark-server">{i18n._({ id: "Bark server address", message: "Bark server address" })}</Label><Input id="bark-server" type="url" value={server ?? String(household.data?.find((row) => row.key === "notifications.bark.server")?.value ?? "")} onChange={(event) => setServer(event.target.value)} placeholder={i18n._({ id: "http://bark.example.com", message: "http://bark.example.com" })} /></div> : null}
    <div className="grid gap-1"><Label htmlFor="bark-device">{i18n._({ id: "Bark device key", message: "Bark device key" })}</Label><Input id="bark-device" type="password" autoComplete="off" value={device} onChange={(event) => setDevice(event.target.value)} placeholder={isSet(barkKeys[0]!) ? i18n._({ id: "Saved; enter a new key to replace it", message: "Saved; enter a new key to replace it" }) : ""} /></div>
    <div className="grid gap-1"><Label htmlFor="bark-encryption">{i18n._({ id: "Bark encryption key", message: "Bark encryption key" })}</Label><Input id="bark-encryption" type="password" autoComplete="new-password" value={key} onChange={(event) => setKey(event.target.value)} placeholder={isSet(barkKeys[1]!) ? i18n._({ id: "Saved; enter a new key to replace it", message: "Saved; enter a new key to replace it" }) : ""} /></div>
    <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={action.busy} onClick={() => void action.run()}>{i18n._({ id: "Save Bark settings", message: "Save Bark settings" })}</Button><Button variant="outline" disabled={testPush.busy || !isSet(barkKeys[0]!) || !isSet(barkKeys[1]!)} onClick={() => void testPush.run()}>{i18n._({ id: "Send test", message: "Send test" })}</Button></div>
    {message ? <p role="status">{message}</p> : null}
  </section>;
}
