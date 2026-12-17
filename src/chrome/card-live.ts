// A card's frame takes a card's new body in place (a "source" message, as a review page's frame does) instead of
// loading its page again, so the runtime keeps the open folds and the picked choices and outlines what changed.
import { useEffect, useRef } from "react";

/**
 * `post` sends a message to the frame; `loadKey` is everything the frame loads by address (its pictures, its
 * density, the server's run): when it moves the frame is a new page, which `hello` then finds out about.
 * Returns what to call when the frame says hello: a page that was still loading when the body changed is behind.
 */
export function useLiveBody(
  post: (msg: object) => void,
  body: string,
  loadKey: string,
): { hello(): void } {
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
    if (ready.current) send.current({ type: "source", program: body });
  }, [body]);
  return {
    hello() {
      ready.current = true;
      // The page was served with the body the card had when it loaded; a later one is sent now.
      if (newest.current !== loaded.current)
        send.current({ type: "source", program: newest.current });
    },
  };
}
