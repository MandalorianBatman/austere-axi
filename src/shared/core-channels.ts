// The First mate core's requests that the owner's hub may send through POST /hub/api/core/invoke.
// The core declares 355 for its own app's windows; the hub's route passes only these, so a view that
// needs another has to name it here, and one
// that no view sends does not stay. test/core-host.test.ts holds each one to the core's own
// declaration (surface "core", reach "views").
export const HUB_CORE_CHANNELS = [
  "inf:cards:list",
  "inf:cards:act",
  "inf:cards:reply",
  "inf:cards:note-done",
  "inf:cards:thread",
  "inf:cards:file",
  "inf:converse",
  "inf:conversation:state",
  "inf:conversation:thread",
  "inf:tasks:board",
  "inf:tasks:detail",
  "inf:task:steer",
  "inf:task:interrupt",
  "inf:task:run",
  "inf:task:close-done",
  "inf:auth:providers",
  "inf:auth:prompt-reply",
  "inf:auth:cancel",
  "inf:accounts:list",
  "inf:accounts:add",
  "inf:accounts:remove",
  "inf:repos:list",
  "inf:repos:setup",
  "inf:repos:remove",
  "inf:models:slots",
  "inf:models:slots:set",
] as const;

export type HubCoreChannel = (typeof HUB_CORE_CHANNELS)[number];

export function isHubCoreChannel(channel: unknown): channel is HubCoreChannel {
  return typeof channel === "string" && (HUB_CORE_CHANNELS as readonly string[]).includes(channel);
}

/** The contract the hub's views were written against; the built core has to report the same major. */
export const CORE_PROTOCOL_VERSION = "16.0.0";
