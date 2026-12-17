// Which folds (Accordion(items, "closed")) the reader has open, by statement name and item
// value. Kept outside the components, so a live update that re-mounts them keeps it; a host
// that loads the frame again (a card whose pictures changed) gets the list and hands it back in `init`.
const open = new Set<string>();
const listeners = new Set<() => void>();

export const isFoldOpen = (id: string): boolean => open.has(id);
export const openFolds = (): string[] => [...open];

export function onFolds(changed: () => void): () => void {
  listeners.add(changed);
  return () => listeners.delete(changed);
}

export function setFoldOpen(id: string, value: boolean): void {
  if (open.has(id) === value) return;
  if (value) open.add(id);
  else open.delete(id);
  for (const l of listeners) l();
}

/** The list a host kept; it crossed postMessage, so anything but strings is dropped. */
export function restoreFolds(ids: unknown): void {
  if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") setFoldOpen(id, true);
}
