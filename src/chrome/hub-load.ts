import { useEffect, useState } from "react";
import { errorText } from "./hub-http.ts";
import { useHub } from "./hub-store.ts";

/**
 * Load a view's data, and again when the store's `version` moves. A load that is still on its way then is aborted. The
 * old answer stays on screen meanwhile, so a refresh keeps scroll and focus.
 */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>): {
  data: T | null;
  error: string | null;
} {
  const version = useHub((s) => s.version);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    load(ctl.signal).then(
      (loaded) => {
        if (ctl.signal.aborted) return;
        setData(loaded);
        setError(null);
      },
      (err: unknown) => {
        if (!ctl.signal.aborted) setError(errorText(err));
      },
    );
    return () => ctl.abort();
  }, [load, version]);
  return { data, error };
}
