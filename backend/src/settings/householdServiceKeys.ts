// HOUSEHOLD-TOOLS-00: how a household connects the services its tools reach. One address key per service (household scope,
// numeric LAN address only: connectors/instances.ts refuses a hostname, so a public vanity URL can never be used), plus the
// per-person key or login a service needs, kept encrypted in that person's own settings. A tool is offered only when its
// address is set and the person has linked their own key (rule 1, 2026-12-07 amendment).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const IMMICH_URL_KEY = "household.immich.url";
export const IMMICH_API_KEY = "person.immich.api_key";
export const PLEX_URL_KEY = "household.plex.url";
export const PLEX_TOKEN_KEY = "person.plex.token";
// INTEG-P4: the house-wide Plex credential. One token stands for the whole house, so it lives at household scope and is what
// `now_playing` reads; each person still keeps their own token above for their own library view.
export const PLEX_OWNER_TOKEN_KEY = "household.plex.owner_token";
export const OVERSEERR_URL_KEY = "household.overseerr.url";
export const OVERSEERR_API_KEY = "person.overseerr.api_key";
export const FRIGATE_URL_KEY = "household.frigate.url";
export const FRIGATE_LOGIN_KEY = "household.frigate.login";
export const FRIGATE_NO_SIGNIN_KEY = "household.frigate.no_signin";
export const FRIGATE_MQTT_URL_KEY = "household.frigate.mqtt_url";
export const FRIGATE_MQTT_LOGIN_KEY = "household.frigate.mqtt_login";
// INTEG-P9: the SHA-256 fingerprint of the https certificate a person confirmed, so an https address is trusted by pin only.
export const FRIGATE_TLS_PIN_KEY = "household.frigate.tls_pin";
// INTEG-P8: the storage box is one household service with two shapes of sign-in (a DSM account, or an SNMPv3 read-only user).
export const STORAGE_URL_KEY = "household.storage.url";
export const STORAGE_LOGIN_KEY = "household.storage.login";
export const PADDY_URL_KEY = "household.paddy.url";
export const PADDY_TOKEN_KEY = "person.paddy.token";
export const PLACES_ENABLED_KEY = "household.places.enabled";
export const FAMILY_FILES_URL_KEY = "household.family_files.url";
export const FAMILY_FILES_LOGIN_KEY = "person.family_files.login";
export const FAMILY_FILES_FOLDER_KEY = "person.family_files.folder";
export const FAMILY_FILES_EXCLUDE_KEY = "person.family_files.exclude";
// INTEG-P3: the OAuth half of the Home Assistant connection. `home.access_token` (homeAssistantKeys.ts) holds whichever access token is
// current; these two hold what keeps it current without a person in the loop.
export const HOME_REFRESH_TOKEN_KEY = "home.refresh_token";
export const HOME_TOKEN_EXPIRES_AT_KEY = "home.token_expires_at";

const address = (key: string, label: string, help: string, group: string) => SettingsKey.parse({ key, scope: "household", selector: "text", default: "", label, help, level: "advanced", lives_in: group, honoured_by: ["home"] });
const personSecret = (key: string, label: string, help: string) => SettingsKey.parse({ key, scope: "person", selector: "text", default: "", label, help, level: "advanced", secret: true, lives_in: "person.integrations_keys", honoured_by: ["home"] });

export const HOUSEHOLD_SERVICE_SETTINGS_KEYS: SettingsKey[] = [
  address(IMMICH_URL_KEY, "Immich address", "The numeric address of your Immich photo server on your home network, for example http://192.168.1.20:2283. Home reaches it only from this machine and never through a public address.", "household.service_media"),
  personSecret(IMMICH_API_KEY, "Your Immich key", "An API key from your own Immich account (Account Settings, API Keys). Home uses it to search your photos and albums, never anyone else's."),
  address(PLEX_URL_KEY, "Plex address", "The numeric address of your Plex server on your home network, for example http://192.168.1.21:32400. Home reaches it only from this machine.", "household.service_media"),
  personSecret(PLEX_TOKEN_KEY, "Your Plex token", "Your own Plex token. Home searches your library with it, so what you can see in Plex is what Home can see, and never more than you are allowed to see."),
  SettingsKey.parse({ key: PLEX_OWNER_TOKEN_KEY, scope: "household", selector: "text", default: "", label: "House Plex token", help: "One Plex token for the whole house, used to see what is playing on every screen. Sign in with a Plex PIN and Home stores the token here. It stays on this machine and is never shown.", level: "advanced", secret: true, lives_in: "household.service_media", honoured_by: ["home"] }),
  address(OVERSEERR_URL_KEY, "Overseerr address", "The numeric address of your Overseerr request page on your home network, for example http://192.168.1.22:5055.", "household.service_media"),
  personSecret(OVERSEERR_API_KEY, "Your Overseerr key", "Your own API key from your Overseerr profile. Requests Home makes with it are yours, and a household admin still approves them in Overseerr."),
  address(FRIGATE_URL_KEY, "Frigate address", "The numeric address of your Frigate camera server on your home network, for example http://192.168.1.23:8971. Home reaches it only from this machine, only for adults, and only to read events and pictures.", "household.service_cameras"),
  SettingsKey.parse({ key: FRIGATE_LOGIN_KEY, scope: "household", selector: "text", default: "", label: "Frigate sign-in", help: "A Frigate user with the viewer role, written as name:password. Home signs in with it to watch camera events and read pictures. It cannot change anything in Frigate. Create one in Frigate under Settings, Users.", level: "advanced", secret: true, lives_in: "household.service_cameras", honoured_by: ["home"] }),
  SettingsKey.parse({ key: FRIGATE_TLS_PIN_KEY, scope: "household", selector: "text", default: "", label: "Frigate certificate fingerprint", help: "The SHA-256 fingerprint of your Frigate server's https certificate, filled in when you confirm it. Leave it empty for an http address.", level: "advanced", lives_in: "household.service_cameras", honoured_by: ["home"] }),
  SettingsKey.parse({ key: FRIGATE_NO_SIGNIN_KEY, scope: "household", selector: "boolean", default: false, label: "Frigate without sign-in", help: "Turn this on only when sign-in is turned off in Frigate itself. Home then watches camera events without a Frigate user. Anyone on your home network can do the same, so turning on sign-in in Frigate is safer.", level: "advanced", lives_in: "household.service_cameras", honoured_by: ["home"] }),
  address(FRIGATE_MQTT_URL_KEY, "Frigate events broker", "Optional, only for a household that already sends Frigate events to a broker. Use a broker login that can only read frigate/#.", "household.service_cameras"),
  SettingsKey.parse({ key: FRIGATE_MQTT_LOGIN_KEY, scope: "household", selector: "text", default: "", label: "Frigate broker sign-in", help: "The broker user name and password Home listens with, written as name:password. Leave it empty when your broker needs no sign-in.", level: "advanced", secret: true, lives_in: "household.service_cameras", honoured_by: ["home"] }),
  address(FAMILY_FILES_URL_KEY, "Family files address", "The numeric address of your WebDAV file server (for example the WebDAV Server package on your Synology) on your home network, like http://192.168.1.24:5005. Home reaches it only from this machine.", "household.service_storage"),
  personSecret(FAMILY_FILES_LOGIN_KEY, "Your family files sign-in", "Your own WebDAV user name and password, written as name:password. Home reads only the one folder you name below."),
  SettingsKey.parse({ key: FAMILY_FILES_FOLDER_KEY, scope: "person", selector: "text", default: "", label: "Your family files folder", help: "The one folder Home may read for you, like /homes/marlow/Documents. Home never goes above it.", level: "advanced", lives_in: "person.integrations_keys", honoured_by: ["home"] }),
  SettingsKey.parse({ key: FAMILY_FILES_EXCLUDE_KEY, scope: "person", selector: "text", default: "", label: "Files Home must skip", help: "Words in a file or folder name that Home must never list or read, separated by commas or new lines. Names with password, key, secret or recovery in them are always skipped.", level: "advanced", lives_in: "person.integrations_keys", honoured_by: ["home"] }),
  SettingsKey.parse({ key: PLACES_ENABLED_KEY, scope: "household", selector: "boolean", default: false, label: "Place search on OpenStreetMap", help: "Lets teens and adults ask Home to find a place or what is nearby. The place name or kind of place they ask about, and nothing else about them or your home, is sent to OpenStreetMap's public servers (nominatim.openstreetmap.org and overpass-api.de). Off by default.", level: "advanced", lives_in: "household.service_other", honoured_by: ["home"] }),
  address(PADDY_URL_KEY, "Paddy address", "The numeric address of your Paddy 3D printer server on your home network, for example http://192.168.1.25:8080. Home reaches it only from this machine.", "household.service_other"),
  personSecret(PADDY_TOKEN_KEY, "Your Paddy token", "A token for your own signed-in screen in Paddy (Menu, Signed-in screens). Paddy decides what the token may do, and Home asks you before it starts or stops a print."),
  SettingsKey.parse({ key: HOME_REFRESH_TOKEN_KEY, scope: "household", selector: "text", default: "", label: "Home Assistant refresh token", help: "The token Home uses to ask your Home Assistant for a new access token after a browser sign-in. It stays on this machine and is never shown.", level: "advanced", secret: true, lives_in: "household.integrations_advanced", honoured_by: ["home"] }),
  SettingsKey.parse({ key: HOME_TOKEN_EXPIRES_AT_KEY, scope: "household", selector: "number", default: 0, label: "Home Assistant token expiry", help: "When the current Home Assistant access token stops working, in milliseconds since the epoch. Zero means it does not expire.", level: "advanced", lives_in: "household.integrations_advanced", honoured_by: ["home"] }),
  address(STORAGE_URL_KEY, "Storage address", "The numeric address of your storage box on your home network, for example http://192.0.2.26:5000. Home reaches it only from this machine.", "household.service_storage"),
  SettingsKey.parse({ key: STORAGE_LOGIN_KEY, scope: "household", selector: "text", default: "", label: "Storage sign-in", help: "name:password for a DSM account, or snmpv3:user:authpassword:privpassword for a read-only SNMPv3 user.", level: "advanced", secret: true, lives_in: "household.service_storage", honoured_by: ["home"] }),
];
