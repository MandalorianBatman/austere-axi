// The "Hosted pages" setting as the hub's menus and the review panel read it: while it is off, Publish is locked everywhere.
// Owner on the local server only (GET /hub/api/settings answers nobody else).
import { create } from "zustand";
import type { SettingsResponse } from "../shared/hub-api.ts";
import { get } from "./hub-http.ts";

/** `null` until the first answer: nothing is locked before the server has said so (the publish route refuses anyway). */
export const useHostedPages = create<{ on: boolean | null }>()(() => ({
  on: null,
}));

export const setHostedPages = (on: boolean): void => useHostedPages.setState({ on });

/** Whether Publish is locked now. */
export const hostedLocked = (): boolean => useHostedPages.getState().on === false;

/** The lock's tooltip: names the switch. */
export const HOSTED_OFF_HINT =
  "Hosted pages is off. Turn on Publish from the browser in Settings › Hosted pages.";

/** Reads the setting. Never rejects: a failed read keeps what was known (the sidebar is a convenience). */
export async function loadHostedPages(signal?: AbortSignal): Promise<void> {
  try {
    const s = await get<SettingsResponse>("/hub/api/settings", signal);
    if (!signal?.aborted) setHostedPages(s.cloud.hosted_pages);
  } catch {
    // keep the last known value
  }
}
