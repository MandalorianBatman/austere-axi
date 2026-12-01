// The one publish path: `publish <file>` at a terminal and the hub's Publish button both call this.
import { expiryOf, publish } from "./cloud.ts";
import type { Published } from "./cloud.ts";
import { placeWithHub } from "./hub.ts";

export interface PublishFlags {
  auto?: boolean;
  /** A new link even when the file has one. */
  fresh?: boolean;
  unlisted?: boolean;
  /** Viewers see each other on the page; false is `--no-presence`. */
  presence?: boolean;
  /** Names to invite. */
  invite?: string[];
  /** How long this publish's invites last: `30m`, `12h`, `7d`, `2w`. */
  expires?: string;
}

/**
 * Upload `abs` (a canonical path) filed under the project the local hub has for it. Throws CloudError as
 * `cloud.publish` does; the attach and --auto check belongs to the caller, which knows where the hub is.
 */
export async function publishFile(abs: string, flags: PublishFlags = {}): Promise<Published> {
  return publish(abs, {
    ...(await placeWithHub(abs)),
    auto: !!flags.auto,
    fresh: !!flags.fresh,
    unlisted: !!flags.unlisted,
    presence: flags.presence !== false,
    invite: flags.invite,
    expiresAt: flags.expires !== undefined ? expiryOf(flags.expires) : undefined,
  });
}
