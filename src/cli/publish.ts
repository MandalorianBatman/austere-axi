// The one publish path: `publish <file>` at a terminal and the hub's Publish button both call this.
import { CloudError, expiryOf, publish } from "./cloud.ts";
import type { Published } from "./cloud.ts";
import { placeWithHub } from "./hub.ts";

export interface PublishFlags {
  auto?: boolean;
  /** A new link even when the file has one. */
  fresh?: boolean;
  unlisted?: boolean;
  public?: boolean;
  /** The name shown on a public page. */
  by?: string;
  /** Viewers see each other on the page; false is `--no-presence`. */
  presence?: boolean;
  /** Names to invite. */
  invite?: string[];
  /** How long this publish's invites last: `30m`, `12h`, `7d`, `2w`. */
  expires?: string;
}

/** A byline's most characters, the service's limit. */
const MAX_BYLINE = 80;

/** Why these flags cannot go together, and what to do; null when they can. */
export function flagConflict({
  auto,
  unlisted,
  public: isPublic,
  by,
  invite,
  expires,
}: PublishFlags): string | null {
  if (isPublic && auto)
    return "--public and --auto do not go together: notes on a public page wait for you. Drop --auto, or use --unlisted --auto.";
  if (isPublic && unlisted)
    return "--public and --unlisted do not go together: use --public for a page anyone can find in search, --unlisted for one only people with the link can open.";
  if (isPublic && (invite?.length || expires !== undefined))
    return "--public does not take --invite or --expires: anyone can read a public page, and people sign in to write notes on it. Drop them, or drop --public to keep the page invite-only.";
  if (by !== undefined && !isPublic)
    return "--by is the name shown on a public page: add --public, or drop --by.";
  if (by !== undefined && by.trim().length > MAX_BYLINE)
    return `--by takes up to ${MAX_BYLINE} characters (emoji count as 2): use a shorter name.`;
  return null;
}

/**
 * Upload `abs` (a canonical path) filed under the project the local hub has for it. Throws CloudError as
 * `cloud.publish` does; the attach and --auto check belongs to the caller, which knows where the hub is.
 */
export async function publishFile(abs: string, flags: PublishFlags = {}): Promise<Published> {
  const conflict = flagConflict(flags);
  if (conflict) throw new CloudError(conflict);
  return publish(abs, {
    ...(await placeWithHub(abs)),
    auto: !!flags.auto,
    fresh: !!flags.fresh,
    unlisted: !!flags.unlisted,
    public: !!flags.public,
    byline: flags.by?.trim() || undefined,
    presence: flags.presence !== false,
    invite: flags.invite,
    expiresAt: flags.expires !== undefined ? expiryOf(flags.expires) : undefined,
  });
}
