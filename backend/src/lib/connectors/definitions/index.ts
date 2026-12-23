// INTEG-P1: the registry of connector types. One entry per type; a later phase appends one line here and adds its own file.
import { frigateDefinition } from "@/lib/connectors/definitions/frigate";
import { homeAssistantDefinition } from "@/lib/connectors/definitions/homeAssistant";
import { plexDefinition } from "@/lib/connectors/definitions/plex";
import { storageDefinition } from "@/lib/connectors/definitions/storage";
import type { ConnectorDefinition } from "@/lib/connectors/definitions/types";
// INTEG-P8: connector types and the household tools that read them are two halves of one setup, so loading this registry also
// loads the tool registry. The side-effect import settles their evaluation order before either runs its body.
import "@/lib/household";

const DEFINITIONS: ConnectorDefinition[] = [homeAssistantDefinition, frigateDefinition, plexDefinition, storageDefinition];

export function listDefinitions(): ConnectorDefinition[] { return DEFINITIONS; }
export function getDefinition(type: string): ConnectorDefinition | undefined { return DEFINITIONS.find((item) => item.type === type); }