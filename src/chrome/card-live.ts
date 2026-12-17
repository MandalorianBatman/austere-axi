// A card's frame takes a card's new body in place (a "source" message, as a review page's frame does) instead of
// loading its page again, so the runtime keeps the open folds and the picked choices and outlines what changed.
import { useEffect, useRef } from "react";

/**
 * `post` sends the frame a body; `loadKey` is everything the frame loads by address (its pictures, its density):
 * when it moves the frame is a new page, which `ready` then finds out about.
 * Returns what to call when the frame says ready, not hello: the runtime listens for a body only once it has begun
 * to render, and a body sent before is lost. A page that was still loading when the body changed is behind: it says
 * which version of the card it was served (`served`), and a different one gets the newest body.
 */
export function useLiveBody(
  post: (program: string) => void,
  body: string,
  loadKey: string,
  version: number,
): { ready(served?: string): void } {
  const ready = useRef(false);
  const newest = useRef(body);
  newest.current = body;
  const current = useRef(version);
  current.current = version;
  const send = useRef(post);
  send.current = post;
  useEffect(() => {
    ready.current = false;
  }, [loadKey]);
  useEffect(() => {
    if (ready.current) send.current(body);
  }, [body]);
  return {
    ready(served) {
      ready.current = true;
      // Sent whenever the versions differ, never compared by text: the served copy is escaped for its page, so a
      // body sent over it would restart a body that is current.
      if (served !== String(current.current)) send.current(newest.current);
    },
  };
}
