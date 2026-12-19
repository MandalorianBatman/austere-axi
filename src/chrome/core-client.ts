// The owner's side of the First mate core: its requests (POST /hub/api/core/invoke), its status, and
// the reload its pushes ask of the views. The local hub only; austere-cloud runs no First mate.
import { useEffect, useRef, useState } from "react";
import type { HubCoreChannel } from "../shared/core-channels.ts";
import type { CoreInvokeResult, FirstMateStatus } from "../shared/hub-api.ts";
import { CLOUD } from "./hub-env.ts";
import { errorText, get, send } from "./hub-http.ts";
import { useHub } from "./hub-store.ts";

/** One request of the core's; throws with the core's own words when it refuses. */
export async function core<T>(channel: HubCoreChannel, ...args: unknown[]): Promise<T> {
  const answer = await send<CoreInvokeResult>("/hub/api/core/invoke", { channel, args });
  if (!answer.ok) throw new Error(answer.error);
  return answer.data.value as T;
}

export async function readFirstMate(): Promise<void> {
  if (CLOUD) return;
  try {
    useHub.setState({ firstMate: await get<FirstMateStatus>("/hub/api/core/status") });
  } catch {
    // An older server has no such route: the hub shows what it showed before.
  }
}

/** A crewmate's turn pushes many times a second; the views read again at most this often. */
const RELOAD_MS = 300;
let reload: ReturnType<typeof setTimeout> | undefined;
const due = new Set<HubCoreChannel>();

/** What each of the core's pushes can change; a push on any other channel reads nothing again. */
const CHANGES: Record<string, readonly HubCoreChannel[] | undefined> = {
  "inf:cards": ["inf:cards:list", "inf:cards:thread"],
  "inf:cards:thread": ["inf:cards:thread"],
  "inf:event": ["inf:conversation:thread", "inf:conversation:state", "inf:tasks:detail"],
  "inf:tasks": ["inf:tasks:board", "inf:tasks:detail", "inf:repos:list"],
  "inf:tasks:delta": ["inf:tasks:board", "inf:tasks:detail"],
  "inf:models:changed": ["inf:models:slots", "inf:accounts:list", "inf:auth:providers"],
};

/** A push on `channel`. With none, a push may have been missed, so everything reads again. */
export function corePushed(channel?: string): void {
  if (channel === undefined) return useHub.setState((s) => ({ coreTick: s.coreTick + 1 }));
  const reads = CHANGES[channel];
  if (!reads) return;
  for (const read of reads) due.add(read);
  reload ??= setTimeout(() => {
    reload = undefined;
    const ticks = { ...useHub.getState().coreTicks };
    for (const read of due) ticks[read] = (ticks[read] ?? 0) + 1;
    due.clear();
    useHub.setState({ coreTicks: ticks });
  }, RELOAD_MS);
}

export const useCoreRunning = (): boolean => useHub((s) => s.firstMate?.state === "running");

/**
 * What one core request answers, read again when the core pushes. The last answer stays on screen
 * meanwhile, so a push moves nothing that did not change.
 */
export function useCore<T>(
  channel: HubCoreChannel,
  args: unknown[] = [],
): { data: T | null; error: string | null } {
  const running = useCoreRunning();
  const tick = useHub((s) => `${s.coreTick}.${s.coreTicks[channel] ?? 0}`);
  const key = JSON.stringify([channel, args]);
  const [read, setRead] = useState<{ key: string; data: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Answers are taken in the order asked, not dropped when a newer push asks again: under a steady
  // stream of pushes a slow request would otherwise never land.
  const asked = useRef(0);
  const taken = useRef(0);
  useEffect(() => {
    if (!running) return;
    const mine = ++asked.current;
    const newest = () => mine > taken.current && ((taken.current = mine), true);
    core<T>(channel, ...args).then(
      (data) => {
        if (!newest()) return;
        setRead({ key, data });
        setError(null);
      },
      (err: unknown) => {
        if (newest()) setError(errorText(err));
      },
    );
    // `key` stands for the channel and its arguments.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [key, tick, running]);
  return { data: running && read?.key === key ? read.data : null, error };
}
