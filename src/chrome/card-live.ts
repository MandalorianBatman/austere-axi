// A card's frame takes a card's new body in place (a "source" message, as a review page's frame does) instead of
// loading its page again, so the runtime keeps the open folds and the picked choices and outlines what changed.
import { useEffect, useRef } from "react";

/**
 * `post` sends the frame a body; `loadKey` is everything the frame loads by address (its pictures, its density):
 * when it moves the frame is a new page, which `ready` then finds out about.
 * Returns what to call when the frame says ready, not hello: the runtime listens for a body only once it has begun
 * to render, and a body sent before is lost. A page that was still loading when the body changed is behind.
 */
export function useLiveBody(
  post: (program: string) => void,
  body: string,
  loadKey: string,
): { ready(): void } {
  const ready = useRef(false);
  const loaded = useRef(body);
  const newest = useRef(body);
  newest.current = body;
  const send = useRef(post);
  send.current = post;
  useEffect(() => {
    ready.current = false;
    loaded.current = newest.current;
  }, [loadKey]);
  useEffect(() => {
    if (ready.current) send.current(body);
  }, [body]);
  return {
    ready() {
      ready.current = true;
      // The page was served with the body the card had when it loaded; a later one is sent now.
      if (newest.current !== loaded.current) send.current(newest.current);
    },
  };
}
