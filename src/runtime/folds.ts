// Which folds (Accordion(items, "closed")) the reader has open, by statement name and item
// value. Kept outside the components, so a live update that re-mounts them keeps it.
const open = new Set<string>();
const listeners = new Set<() => void>();

export const isFoldOpen = (id: string): boolean => open.has(id);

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
