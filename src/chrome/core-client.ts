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

export function corePushed(): void {
  reload ??= setTimeout(() => {
    reload = undefined;
    useHub.setState((s) => ({ coreTick: s.coreTick + 1 }));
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
  const tick = useHub((s) => s.coreTick);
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
