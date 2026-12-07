// HOUSEHOLD-TOOLS-00: how a household connects the services its tools reach. One address key per service (household scope,
// numeric LAN address only: connectors/instances.ts refuses a hostname, so a public vanity URL can never be used), plus the
// per-person key or login a service needs, kept encrypted in that person's own settings. A tool is offered only when its
// address is set and the person has linked their own key (rule 1, 2026-12-07 amendment).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const IMMICH_URL_KEY = "household.immich.url";
export const IMMICH_API_KEY = "person.immich.api_key";
export const PLEX_URL_KEY = "household.plex.url";
export const PLEX_TOKEN_KEY = "person.plex.token";
export const OVERSEERR_URL_KEY = "household.overseerr.url";
export const OVERSEERR_API_KEY = "person.overseerr.api_key";
export const FRIGATE_URL_KEY = "household.frigate.url";

const address = (key: string, label: string, help: string) => SettingsKey.parse({ key, scope: "household", selector: "text", default: "", label, help, level: "advanced", lives_in: "household.integrations", honoured_by: ["home"] });
const personSecret = (key: string, label: string, help: string) => SettingsKey.parse({ key, scope: "person", selector: "text", default: "", label, help, level: "advanced", secret: true, lives_in: "person.integrations", honoured_by: ["home"] });

export const HOUSEHOLD_SERVICE_SETTINGS_KEYS: SettingsKey[] = [
  address(IMMICH_URL_KEY, "Immich address", "The numeric address of your Immich photo server on your home network, for example http://192.168.1.20:2283. Home reaches it only from this machine and never through a public address."),
  personSecret(IMMICH_API_KEY, "Your Immich key", "An API key from your own Immich account (Account Settings, API Keys). Home uses it to search your photos and albums, never anyone else's."),
  address(PLEX_URL_KEY, "Plex address", "The numeric address of your Plex server on your home network, for example http://192.168.1.21:32400. Home reaches it only from this machine."),
  personSecret(PLEX_TOKEN_KEY, "Your Plex token", "Your own Plex token. Home searches your library with it, so what you can see in Plex is what Home can see, and never more than your age allows."),
  address(OVERSEERR_URL_KEY, "Overseerr address", "The numeric address of your Overseerr request page on your home network, for example http://192.168.1.22:5055."),
  personSecret(OVERSEERR_API_KEY, "Your Overseerr key", "Your own API key from your Overseerr profile. Requests Home makes with it are yours, and a household admin still approves them in Overseerr."),
  address(FRIGATE_URL_KEY, "Frigate address", "The numeric address of your Frigate camera server on your home network, for example http://192.168.1.23:5000. Frigate has no sign-in of its own, so Home reaches it only from this machine, only for adults, and only to read the list of events. It never shows the address or a live picture."),
];
