// Run in Terminal on a step's command: only a host that can open a terminal on the reader's own computer offers it
// (the hub's focused card, in `init`), so a page, a card preview or a phone shows Copy alone.
import { useSyncExternalStore } from "react";

type Ask = (command: string) => void;

let ask: Ask | null = null;
const listeners = new Set<() => void>();

export function offerTerminal(send: Ask): void {
  ask = send;
  for (const l of listeners) l();
}

const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => listeners.delete(changed);
};
const current = () => ask;

export const useTerminal = (): Ask | null => useSyncExternalStore(subscribe, current, current);
