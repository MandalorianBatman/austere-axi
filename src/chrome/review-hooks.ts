import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { TouchEvent } from "react";

/** The time now, again every `every` ms: for a label that counts up ("4 min", "sending again in 2 s"). */
export function useNow(every = 30_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(t);
  }, [every]);
  return now;
}

/** A class on <html> while `on` holds: the page's CSS reads state from it (`is-archived`, `panel-closed`). */
export function useRootClass(name: string, on: boolean): void {
  // Before the paint: the next page in the owner's app never shows a frame with the last page's class.
  useLayoutEffect(() => {
    document.documentElement.classList.toggle(name, on);
    // Gone with the page that set it: the hub, or the next page, starts without it.
    return () => document.documentElement.classList.remove(name);
  }, [name, on]);
}

export type Loaded<T> = { status: "loading" } | { status: "error" } | { status: "done"; data: T };

/**
 * GET `url` as JSON while the component is mounted. A new `url`, or leaving, aborts the load in flight, so an answer
 * to an earlier ask never replaces a later one. `null` asks for nothing.
 */
export function useFetchJson<T>(url: string | null): Loaded<T> {
  const [state, setState] = useState<{ url: string | null; result: Loaded<T> }>({
    url,
    result: { status: "loading" },
  });
  useEffect(() => {
    if (url === null) return;
    const ctl = new AbortController();
    fetch(url, { signal: ctl.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return (await r.json().catch(() => ({}))) as T;
      })
      .then(
        (data) => {
          if (!ctl.signal.aborted) setState({ url, result: { status: "done", data } });
        },
        () => {
          if (!ctl.signal.aborted) setState({ url, result: { status: "error" } });
        },
      );
    return () => ctl.abort();
  }, [url]);
  // An answer belongs to the url it was asked for: after a change of url the old answer is not shown.
  return state.url === url ? state.result : { status: "loading" };
}

const NARROW = "(width <= 860px)";

/** Whether the screen is narrow (a phone): the notes are a sheet under the page, and History and the others are popovers. */
export function useNarrow(): boolean {
  return useSyncExternalStore(
    (on) => {
      const mq = window.matchMedia(NARROW);
      mq.addEventListener("change", on);
      return () => mq.removeEventListener("change", on);
    },
    () => window.matchMedia(NARROW).matches,
  );
}

/** Touch handlers for a vertical swipe: `onSwipe` gets how far the finger moved down (negative: up). */
export function swipe(onSwipe: (dy: number) => void): {
  onTouchStart: (e: TouchEvent) => void;
  onTouchEnd: (e: TouchEvent) => void;
} {
  let from: number | null = null;
  return {
    onTouchStart: (e) => {
      from = e.touches[0].clientY;
    },
    onTouchEnd: (e) => {
      if (from != null) onSwipe(e.changedTouches[0].clientY - from);
      from = null;
    },
  };
}
